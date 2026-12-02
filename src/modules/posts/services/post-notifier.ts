import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { BotApiProvider, ChannelView, TenantDirectory } from "../../channels/index.js";
import type { PostRow } from "../schema.js";

export interface PostNotifier {
  /** Sends a message to the post's editor through the channel's bot; never throws. */
  notifyEditor(
    post: PostRow,
    channel: Pick<ChannelView, "botId">,
    key: string,
    params: I18nParams,
    extra?: {
      /** A function builds buttons in the editor's language. */
      reply_markup?: InlineKeyboardMarkup | ((t: (key: string) => string) => InlineKeyboardMarkup);
      /** Params whose value is another message key, translated in the editor's language. */
      keyParams?: Readonly<Record<string, string>>;
    },
  ): Promise<boolean>;
}

/** Public link to a channel message; basic groups have none. */
export function messageLink(
  channel: Pick<ChannelView, "username" | "telegramChatId">,
  messageId: number,
): string | null {
  if (channel.username) return `https://t.me/${channel.username}/${messageId}`;
  const id = String(channel.telegramChatId);
  if (id.startsWith("-100")) return `https://t.me/c/${id.slice(4)}/${messageId}`;
  return null;
}

export function createPostNotifier(deps: {
  readonly i18n: I18n;
  readonly directory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly logger: Logger;
}): PostNotifier {
  const log = deps.logger.child({ component: "post-notifier" });
  return {
    async notifyEditor(post, channel, key, params, extra) {
      try {
        const handle = await deps.getBotApi(channel.botId);
        if (!handle) {
          log.warn({ postId: post.id, key }, "editor notification skipped: bot unavailable");
          return false;
        }
        const locale = await deps.directory.getUserLocale(post.editorTelegramUserId);
        const translated = Object.fromEntries(
          Object.entries(extra?.keyParams ?? {}).map(([name, messageKey]) => [
            name,
            deps.i18n.t(locale, messageKey),
          ]),
        );
        const raw = extra?.reply_markup;
        const markup =
          typeof raw === "function" ? raw((messageKey) => deps.i18n.t(locale, messageKey)) : raw;
        await handle.api.sendMessage(
          post.editorTelegramUserId,
          deps.i18n.t(locale, key, { ...params, ...translated }),
          markup ? { reply_markup: markup } : {},
        );
        return true;
      } catch (error) {
        log.warn(
          { postId: post.id, key, ...describeTelegramError(error) },
          "editor notification failed",
        );
        return false;
      }
    },
  };
}
