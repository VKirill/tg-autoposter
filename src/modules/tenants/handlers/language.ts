import { Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import {
  describeTelegramError,
  isBotTokenFormat,
  type BotContext,
  type PendingInputStore,
} from "../../../infrastructure/telegram/index.js";
import type { TelegramUserService } from "../services/telegram-user-service.js";

export const ROTATE_TOKEN_INPUT = "rotate-token";

const LANGUAGE_KEYBOARD: InlineKeyboardMarkup = {
  inline_keyboard: [
    [
      { text: "🇷🇺 Русский", callback_data: "tn|lang|ru" },
      { text: "🇬🇧 English", callback_data: "tn|lang|en" },
    ],
  ],
};

/**
 * Runs before the access check on every bot: `/lang` for everyone, and a guard
 * that deletes bot tokens pasted into a tenant bot outside `/updatebot`.
 */
export function createPreAccessComposer(deps: {
  readonly users: TelegramUserService;
  readonly pendingInput: PendingInputStore;
}): Composer<BotContext> {
  const { users, pendingInput } = deps;
  const composer = new Composer<BotContext>();

  composer.command("lang", async (ctx) => {
    await ctx.reply(ctx.t("tenants-lang-choose"), { reply_markup: LANGUAGE_KEYBOARD });
  });

  composer.callbackQuery("tn|lang", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply(ctx.t("tenants-lang-choose"), { reply_markup: LANGUAGE_KEYBOARD });
  });

  composer.callbackQuery(/^tn\|lang\|(ru|en)$/, async (ctx) => {
    const locale = ctx.match[1] === "en" ? "en" : "ru";
    await users.setLanguage(ctx.from.id, locale);
    ctx.locale = locale;
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageText(ctx.t("tenants-lang-set"));
    } catch (error) {
      ctx.log.debug({ telegram: describeTelegramError(error) }, "language message not edited");
    }
    ctx.log.info({ telegramUserId: ctx.from.id, locale }, "language changed");
  });

  composer.chatType("private").on("message:text", async (ctx, next) => {
    if (ctx.botRecord.kind === "primary" || !isBotTokenFormat(ctx.message.text.trim())) {
      return next();
    }
    const pending = await pendingInput.peek(ctx.botRecord.id, ctx.from.id);
    if (pending?.kind === ROTATE_TOKEN_INPUT) return next();
    try {
      await ctx.deleteMessage();
    } catch (error) {
      ctx.log.warn(
        { telegramUserId: ctx.from.id, telegram: describeTelegramError(error) },
        "token message not deleted",
      );
    }
    await ctx.reply(ctx.t("tenants-token-use-updatebot"));
  });

  return composer;
}
