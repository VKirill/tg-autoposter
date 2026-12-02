import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { BotHandle, ChannelView } from "../../channels/index.js";
import { hasBlockingIssues, toSendPlan, type ContentIssue } from "../models/post-content.js";
import type { NoteRow, PostRow } from "../schema.js";
import { executeSendPlan } from "./telegram-sender.js";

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
}

/** Sends a silent copy of the content, then the draft menu message. */
export function createPreviewService(deps: PreviewServiceDeps): PreviewService {
  const log = deps.logger.child({ component: "preview" });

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
      if (!hasBlockingIssues(input.issues)) {
        try {
          await executeSendPlan(
            handle.api,
            chatId,
            toSendPlan(input.note.content, { silent: true }),
          );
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
      await handle.api.sendMessage(chatId, service.menuText(t, input), {
        reply_markup: deps.buildKeyboard(t, input.post, input.channel),
      });
    },
  };
  return service;
}
