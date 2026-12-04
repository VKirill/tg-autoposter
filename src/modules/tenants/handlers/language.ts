import { Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import {
  describeTelegramError,
  isBotTokenFormat,
  mainMenuRow,
  type BotContext,
  type MenuRegistry,
  type PendingInputStore,
} from "../../../infrastructure/telegram/index.js";
import type { AccessService } from "../services/access-service.js";
import type { TelegramUserService } from "../services/telegram-user-service.js";
import { hasTenantAccess } from "./access.js";
import { renderMainMenu } from "./main-menu.js";

export const ROTATE_TOKEN_INPUT = "rotate-token";

function languageKeyboard(ctx: BotContext, includeMainMenu: boolean): InlineKeyboardMarkup {
  const rows: InlineKeyboardMarkup["inline_keyboard"] = [
    [
      { text: ctx.t("tenants-lang-button-ru"), callback_data: "tn|lang|ru" },
      { text: ctx.t("tenants-lang-button-en"), callback_data: "tn|lang|en" },
    ],
    [{ text: ctx.t("tenants-lang-auto"), callback_data: "tn|lang|auto" }],
  ];
  if (includeMainMenu) rows.push(mainMenuRow(ctx.t));
  return { inline_keyboard: rows };
}

/**
 * Runs before the access check on every bot: `/lang` for everyone, and a guard
 * that deletes bot tokens pasted into a tenant bot outside `/updatebot`.
 */
export function createPreAccessComposer(deps: {
  readonly users: TelegramUserService;
  readonly access: AccessService;
  readonly pendingInput: PendingInputStore;
  readonly menuRegistry: MenuRegistry;
}): Composer<BotContext> {
  const { users, access, pendingInput, menuRegistry } = deps;
  const composer = new Composer<BotContext>();

  composer.command("lang", async (ctx) => {
    const includeMainMenu = await hasTenantAccess(ctx, access);
    await ctx.reply(ctx.t("tenants-lang-choose"), {
      reply_markup: languageKeyboard(ctx, includeMainMenu),
    });
  });

  composer.callbackQuery("tn|lang", async (ctx) => {
    await ctx.answerCallbackQuery();
    const includeMainMenu = await hasTenantAccess(ctx, access);
    const reply_markup = languageKeyboard(ctx, includeMainMenu);
    try {
      await ctx.editMessageText(ctx.t("tenants-lang-choose"), { reply_markup });
    } catch (error) {
      ctx.log.debug({ telegram: describeTelegramError(error) }, "language menu not edited");
      await ctx.reply(ctx.t("tenants-lang-choose"), { reply_markup });
    }
  });

  composer.callbackQuery(/^tn\|lang\|(ru|en|auto)$/, async (ctx) => {
    const choice = ctx.match[1] === "auto" ? null : ctx.match[1] === "en" ? "en" : "ru";
    await users.setLanguage(ctx.from.id, choice);
    const locale = choice ?? (await users.getLocale(ctx.from.id, ctx.from.language_code));
    ctx.locale = locale;
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageText(ctx.t("tenants-lang-set"));
    } catch (error) {
      ctx.log.debug({ telegram: describeTelegramError(error) }, "language message not edited");
    }
    ctx.log.info({ telegramUserId: ctx.from.id, language: choice }, "language changed");
    if (await hasTenantAccess(ctx, access))
      await renderMainMenu(ctx, menuRegistry, { edit: false });
  });

  composer.callbackQuery(/^tn\|lang\|.*$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-generic") });
    ctx.log.warn(
      { botId: ctx.botRecord.id, telegramUserId: ctx.from.id },
      "unknown language choice",
    );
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
