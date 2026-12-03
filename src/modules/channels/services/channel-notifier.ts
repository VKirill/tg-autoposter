import { GrammyError, type Api } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { BotApiProvider, TenantDirectory } from "../types.js";

/** An inline button whose label is translated for each recipient. */
export type NotifyButton =
  | { readonly labelKey: string; readonly callbackData: string }
  | { readonly labelKey: string; readonly url: string };

export interface NotifyExtra {
  readonly buttons?: readonly (readonly NotifyButton[])[];
  /** Already localized raw keyboard for modules that compose custom buttons. */
  readonly reply_markup?: { readonly inline_keyboard: InlineKeyboardButton[][] };
  /**
   * Params whose values are locale keys, translated for each recipient (e.g. a
   * role name). A list of keys is translated and joined with ", ".
   */
  readonly translatedParams?: Readonly<Record<string, string | readonly string[]>>;
}

export interface ChannelNotifier {
  /** Sends a localized message to each user through the tenant bot; never throws. */
  notifyUsers(
    botId: string,
    userIds: readonly number[],
    key: string,
    params?: I18nParams,
    extra?: NotifyExtra,
  ): Promise<void>;
  notifyTenantAdmins(
    tenantId: string,
    botId: string,
    key: string,
    params?: I18nParams,
    extra?: NotifyExtra,
  ): Promise<void>;
}

/** Users who blocked the bot or never opened it: not worth a warning about failure. */
function isUnreachable(error: unknown): boolean {
  if (!(error instanceof GrammyError)) return false;
  return (
    error.error_code === 403 ||
    (error.error_code === 400 && /chat not found/i.test(error.description))
  );
}

export function createChannelNotifier(deps: {
  readonly i18n: I18n;
  readonly directory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly logger: Logger;
}): ChannelNotifier {
  const log = deps.logger.child({ component: "channel-notifier" });

  async function send(
    api: Api,
    botId: string,
    userId: number,
    key: string,
    params: I18nParams | undefined,
    extra: NotifyExtra | undefined,
  ): Promise<void> {
    try {
      const locale = await deps.directory.getUserLocale(userId);
      const keyboard = extra?.buttons?.map((row) =>
        row.map((button): InlineKeyboardButton =>
          "url" in button
            ? { text: deps.i18n.t(locale, button.labelKey), url: button.url }
            : { text: deps.i18n.t(locale, button.labelKey), callback_data: button.callbackData },
        ),
      );
      const translated = Object.fromEntries(
        Object.entries(extra?.translatedParams ?? {}).map(([name, keys]) => [
          name,
          (typeof keys === "string" ? [keys] : keys)
            .map((paramKey) => deps.i18n.t(locale, paramKey))
            .join(", "),
        ]),
      );
      await api.sendMessage(
        userId,
        deps.i18n.t(locale, key, { ...params, ...translated }),
        extra?.reply_markup
          ? { reply_markup: extra.reply_markup }
          : keyboard
            ? { reply_markup: { inline_keyboard: keyboard } }
            : {},
      );
      log.debug({ botId, userId, key }, "notification sent");
    } catch (error) {
      const summary = describeTelegramError(error);
      if (isUnreachable(error)) {
        log.warn({ botId, userId, errorCode: summary.errorCode }, "notification skipped");
      } else {
        log.warn({ botId, userId, key, telegram: summary }, "notification failed");
      }
    }
  }

  const notifier: ChannelNotifier = {
    async notifyUsers(botId, userIds, key, params, extra) {
      const handle = await deps.getBotApi(botId);
      if (!handle) {
        log.warn({ botId, key }, "notification skipped: bot unavailable");
        return;
      }
      for (const userId of new Set(userIds)) {
        await send(handle.api, botId, userId, key, params, extra);
      }
    },

    async notifyTenantAdmins(tenantId, botId, key, params, extra) {
      const ids = await deps.directory.listTenantAdminIds(tenantId);
      await notifier.notifyUsers(botId, ids, key, params, extra);
    },
  };
  return notifier;
}
