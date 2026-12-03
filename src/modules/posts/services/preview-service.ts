import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { BotHandle, ChannelView } from "../../channels/index.js";
import { hasBlockingIssues, toSendPlan, type ContentIssue } from "../models/post-content.js";
import type { NoteRow, PostRow } from "../schema.js";
import { postViewOf, type PublishHooks } from "./publish-hooks.js";
import { executeSendPlan } from "./telegram-sender.js";
import {
  identityRenderHooks,
  renderInputFor,
  type RenderHooksRef,
  type RenderWarning,
} from "./render-hooks.js";

export type Translate = (key: string, params?: I18nParams) => string;

/** Builds the inline post menu (lives in handlers; injected to keep the layer order). */
export type DraftKeyboardBuilder = (
  t: Translate,
  post: PostRow,
  channel: ChannelView | null,
) => InlineKeyboardMarkup;

export interface PreviewInput {
  readonly post: PostRow;
  readonly note: NoteRow;
  readonly channel: ChannelView | null;
  readonly issues: readonly ContentIssue[];
  readonly locale: Locale;
  readonly tenant?: TenantContext;
  readonly skipPostExtras?: boolean;
}

export interface PreviewService {
  send(handle: BotHandle, chatId: number, input: PreviewInput): Promise<void>;
  /** The menu text: number, channel and issue lines. */
  menuText(t: Translate, input: Pick<PreviewInput, "post" | "channel" | "issues">): string;
}

export interface PreviewServiceDeps {
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly buildKeyboard: DraftKeyboardBuilder;
  /** Template rendering and extra menu rows (Task 31); identity when absent. */
  readonly hooks?: RenderHooksRef;
  /** Cross-module menu rows (Task 36). */
  readonly publishHooks?: PublishHooks;
}

/** Sends a silent copy of the content, then the draft menu message. */
export function createPreviewService(deps: PreviewServiceDeps): PreviewService {
  const log = deps.logger.child({ component: "preview" });
  const hooks = () => deps.hooks?.current ?? identityRenderHooks;

  const service: PreviewService = {
    menuText(t, { post, channel, issues }) {
      const lines = [
        t("posts-draft-menu", {
          number: post.number,
          channel: channel?.title ?? t("posts-channel-none"),
        }),
      ];
      for (const issue of issues) {
        lines.push(
          `${issue.severity === "error" ? "⛔" : "⚠️"} ${t(`posts-issue-${issue.code}`, issue.params)}`,
        );
      }
      return lines.join("\n");
    },

    async send(handle, chatId, input) {
      const t: Translate = (key, params) => deps.i18n.t(input.locale, key, params);
      const { post } = input;
      let issues: readonly ContentIssue[] = input.issues;
      let warnings: readonly RenderWarning[] = [];
      if (!hasBlockingIssues(issues)) {
        try {
          const rendered = await hooks().render({
            ...renderInputFor(post, input.channel?.botId ?? "", input.note.content, "preview"),
            ...(input.skipPostExtras ? { skipPostExtras: true } : {}),
          });
          if (!rendered.ok) {
            issues = [...issues, ...rendered.error];
          } else {
            warnings = rendered.value.warnings;
            await executeSendPlan(
              handle.api,
              chatId,
              toSendPlan(
                rendered.value.content,
                { ...post.options, silent: true },
                {
                  inlineKeyboard: rendered.value.keyboard,
                },
              ),
            );
          }
        } catch (error) {
          const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
          log.warn(
            {
              tenantId: input.post.tenantId,
              postId: input.post.id,
              errorCode:
                describeTelegramError(cause).errorCode ?? describeTelegramError(cause).kind,
            },
            "preview send failed",
          );
        }
      }
      const lines = [service.menuText(t, { ...input, issues })];
      for (const warning of warnings) {
        lines.push(`⚠️ ${t(`posts-render-warning-${warning.replaceAll("_", "-")}`)}`);
      }
      const keyboard = deps.buildKeyboard(t, post, input.channel);
      const rowInput = {
        tenantId: post.tenantId,
        postId: post.id,
        postNumber: post.number,
        status: post.status,
        locale: input.locale,
        longFormat: post.options.longFormat ?? "none",
      };
      const [extraRows, issueRows] = await Promise.all([
        hooks().menuRows(rowInput),
        hooks().issueActions({ ...rowInput, issues }),
      ]);
      const contributions: unknown[][] = [];
      if (deps.publishHooks && input.tenant && post.noteId) {
        const view = postViewOf(
          { ...post, noteId: post.noteId },
          input.note.content,
          input.channel?.botId ?? "",
        );
        for (const contribution of deps.publishHooks.menuContributions()) {
          for (const row of await contribution.buttons(view, input.tenant, (key, params) =>
            deps.i18n.t(input.locale, key, params),
          )) {
            contributions.push([...row]);
          }
        }
      }
      await handle.api.sendMessage(chatId, lines.join("\n"), {
        reply_markup: {
          inline_keyboard: [
            ...keyboard.inline_keyboard,
            ...issueRows,
            ...extraRows,
            ...(contributions as never),
          ],
        },
      });
    },
  };
  return service;
}
