import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { PublishContentTransformer } from "../../posts/index.js";
import type { TemplateService } from "../../templates/index.js";
import { rewriteUrlButtons } from "../models/button-rewrite.js";
import { newLinkCode } from "../models/link-code.js";
import { linksRepository } from "../repositories/links-repository.js";

export interface ClickTrackingDeps {
  readonly db: Database;
  readonly logger: Logger;
  /** Public base url of the webhook server; tracking is off when unset. */
  readonly publicBaseUrl: string | undefined;
  readonly templates: Pick<TemplateService, "getTemplate">;
  readonly clock?: Clock;
}

export interface ClickTrackingService {
  readonly clickTransformer: PublishContentTransformer;
  /** Public redirect lookup by code; no tenant filter because the code is unguessable. */
  resolveTarget(
    code: string,
  ): Promise<{ readonly tenantId: string; readonly targetUrl: string } | null>;
  recordClick(tenantId: string, code: string): Promise<void>;
}

/** Postgres unique violation of the generated `code` (the upsert target itself never throws). */
function isCodeCollision(error: unknown): boolean {
  return (
    error !== null && typeof error === "object" && (error as { code?: unknown }).code === "23505"
  );
}

const MAX_CODE_ATTEMPTS = 3;

/**
 * Rewrites post url buttons to `/r/<code>` redirect links when the channel
 * template enables click tracking and the deployment has a public base url.
 */
export function createClickTrackingService(deps: ClickTrackingDeps): ClickTrackingService {
  const log = deps.logger.child({ component: "click-tracking" });
  const clock = deps.clock ?? systemClock;

  return {
    async resolveTarget(code) {
      const link = await linksRepository.findByCode(deps.db, code);
      return link ? { tenantId: link.tenantId, targetUrl: link.targetUrl } : null;
    },

    async recordClick(tenantId, code) {
      await linksRepository.insertClick(deps.db, {
        tenantId,
        code,
        at: clock.now(),
        telegramUserId: null,
      });
    },

    clickTransformer: {
      name: "analytics-clicks",
      async transform({ post, content }) {
        if (!deps.publicBaseUrl) {
          log.debug({ postId: post.id }, "click tracking off: no PUBLIC_BASE_URL");
          return content;
        }
        if (!post.channelId) return content;
        const template = await deps.templates.getTemplate(
          { tenantId: post.tenantId },
          post.channelId,
          post.profile,
        );
        if (template.trackClicks === false) return content;

        // Template buttons are appended by the render hook rather than stored in
        // the note, but they are part of the keyboard being published. Expose the
        // same row-major URL sequence to the publish job so replacements line up.
        const buttons = [
          ...content.buttons.map((row) => row.map((button) => ({ ...button }))),
          ...template.buttons.map((row) => row.map((button) => ({ ...button }))),
        ];
        if (buttons.length === 0) return content;

        const baseHost = new URL(deps.publicBaseUrl).host;
        // Row-major scan mirroring rewriteUrlButtons; every button consumes an index.
        const eligible: { index: number; url: string }[] = [];
        let index = 0;
        for (const row of buttons) {
          for (const button of row) {
            const current = index;
            index += 1;
            try {
              const parsed = new URL(button.url);
              if (
                (parsed.protocol === "http:" || parsed.protocol === "https:") &&
                parsed.host !== baseHost
              ) {
                eligible.push({ index: current, url: button.url });
              }
            } catch {
              // Not a url at all: untouched by the rewrite as well.
            }
          }
        }
        if (eligible.length === 0) return content;

        const codes = new Map<number, string>();
        // Postgres aborts the whole transaction after any error, so a collision of the
        // random code restarts the transaction with fresh codes instead of retrying inside it.
        for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
          const fresh = new Map(eligible.map((button) => [button.index, newLinkCode()]));
          try {
            await deps.db.transaction(async (tx) => {
              for (const button of eligible) {
                const stored = await linksRepository.upsertLink(tx, {
                  tenantId: post.tenantId,
                  postId: post.id,
                  buttonIndex: button.index,
                  targetUrl: button.url,
                  code: fresh.get(button.index) as string,
                });
                codes.set(button.index, stored);
              }
            });
            break;
          } catch (error) {
            if (!isCodeCollision(error) || attempt === MAX_CODE_ATTEMPTS - 1) throw error;
            codes.clear();
          }
        }

        const base = deps.publicBaseUrl.replace(/\/+$/, "");
        const rewritten = rewriteUrlButtons(
          buttons,
          (buttonIndex) => `${base}/r/${codes.get(buttonIndex) ?? ""}`,
          deps.publicBaseUrl,
        );
        log.info({ postId: post.id, buttons: eligible.length }, "click tracking applied");
        return { ...content, buttons: rewritten };
      },
    },
  };
}
