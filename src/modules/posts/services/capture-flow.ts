import type { Redis } from "ioredis";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { tenantLogContext, type TenantContext } from "../../../shared/index.js";
import type { BotHandle } from "../../channels/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import { validate } from "../models/post-content.js";
import type { DraftService } from "./draft-service.js";
import { errorParams } from "./post-errors.js";
import type { PreviewService } from "./preview-service.js";

const MODE_TTL_S = 1800;

export const editModeKey = (botId: string, userId: number) => `posts:edit:${botId}:${userId}`;
export const captureModeKey = (botId: string, userId: number) => `posts:capture:${botId}:${userId}`;

export type CaptureOutcome = "draft" | "note" | "edited" | "rejected";

export interface CaptureResult {
  readonly outcome: CaptureOutcome;
  /** The draft created or edited; null for notes and refusals. */
  readonly postId: string | null;
}

export interface CaptureInput {
  readonly tenant: TenantContext;
  readonly handle: BotHandle;
  /** Private chat with the sender. */
  readonly chatId: number;
  readonly locale: Locale;
  readonly content: PostContentJson;
}

export interface CaptureFlow {
  /** Edit key → replace content; `/newdraft` key → note only; otherwise a new draft. */
  ingest(input: CaptureInput): Promise<CaptureResult>;
  /** Re-sends the preview and menu of an existing post. */
  resendPreview(input: Omit<CaptureInput, "content">, postId: string): Promise<boolean>;
  setEditMode(tenant: TenantContext, postId: string): Promise<void>;
  setNoteMode(tenant: TenantContext): Promise<void>;
  /** Clears both capture modes; true when at least one mode was active. */
  clear(botId: string, userId: number): Promise<boolean>;
}

export interface CaptureFlowDeps {
  readonly redis: Redis;
  readonly i18n: I18n;
  readonly drafts: DraftService;
  readonly preview: PreviewService;
  readonly logger: Logger;
}

/** Shared by the capture handler (single messages) and the album flush job. */
export function createCaptureFlow(deps: CaptureFlowDeps): CaptureFlow {
  const { redis, drafts, preview } = deps;
  const log = deps.logger.child({ component: "capture" });

  const flow: CaptureFlow = {
    async ingest({ tenant, handle, chatId, locale, content }) {
      const t = (key: string, params?: Record<string, string | number>) =>
        deps.i18n.t(locale, key, params);
      const editPostId = await redis.getdel(editModeKey(tenant.botId, tenant.actorTelegramId));
      if (editPostId) {
        const result = await drafts.replaceContent(tenant, editPostId, content);
        if (!result.ok) {
          log.info(
            { ...tenantLogContext(tenant), postId: editPostId, code: result.error.code },
            "content replace refused",
          );
          await handle.api.sendMessage(
            chatId,
            deps.i18n.t(
              locale,
              result.error.messageKey,
              errorParams(result.error, (key) => deps.i18n.t(locale, key)),
            ),
          );
          return { outcome: "rejected", postId: null };
        }
        const { post, note, channel, issues } = result.value;
        await handle.api.sendMessage(chatId, t("posts-content-updated", { number: post.number }));
        if (note) await preview.send(handle, chatId, { post, note, channel, issues, locale });
        return { outcome: "edited", postId: post.id };
      }

      const mode = await redis.getdel(captureModeKey(tenant.botId, tenant.actorTelegramId));
      if (mode === "note") {
        const { note } = await drafts.createDraft(tenant, content, { noteOnly: true });
        await handle.api.sendMessage(chatId, t("posts-note-saved", { number: note.number }));
        return { outcome: "note", postId: null };
      }

      const created = await drafts.createDraft(tenant, content, { noteOnly: false });
      if (!created.post) return { outcome: "note", postId: null };
      await preview.send(handle, chatId, {
        post: created.post,
        note: created.note,
        channel: created.channel,
        issues: created.issues,
        locale,
        tenant,
        skipPostExtras: true,
      });
      return { outcome: "draft", postId: created.post.id };
    },

    async resendPreview({ tenant, handle, chatId, locale }, postId) {
      const loaded = await drafts.loadPost(tenant, postId);
      if (!loaded?.note) return false;
      await preview.send(handle, chatId, {
        post: loaded.post,
        note: loaded.note,
        channel: loaded.channel,
        issues: validate(loaded.note.content),
        locale,
        tenant,
      });
      return true;
    },

    async setEditMode(tenant, postId) {
      await redis.set(editModeKey(tenant.botId, tenant.actorTelegramId), postId, "EX", MODE_TTL_S);
    },

    async setNoteMode(tenant) {
      await redis.set(
        captureModeKey(tenant.botId, tenant.actorTelegramId),
        "note",
        "EX",
        MODE_TTL_S,
      );
    },

    async clear(botId, userId) {
      const deletedCount = await redis.del(
        editModeKey(botId, userId),
        captureModeKey(botId, userId),
      );
      const cleared = deletedCount > 0;
      log.debug({ botId, cleared }, "posts capture modes cleared");
      return cleared;
    },
  };
  return flow;
}
