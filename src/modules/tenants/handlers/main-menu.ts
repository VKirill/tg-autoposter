import { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import {
  describeTelegramError,
  type BotContext,
  type MenuRegistry,
  type MenuSection,
} from "../../../infrastructure/telegram/index.js";

/** Callback of the "back to the main menu" button. */
export const MAIN_MENU_CALLBACK = "mm|home";

/** Tenants' own sections: bot settings for owners/admins, language for everyone. */
export const TENANTS_MENU_SECTIONS: readonly MenuSection[] = [
  {
    id: "bot",
    order: 900,
    labelKey: "tenants-menu-bot",
    callback: "tn|bot",
    visible: (ctx) => ctx.tenant?.role === "owner" || ctx.tenant?.role === "admin",
  },
  {
    id: "lang",
    order: 950,
    labelKey: "tenants-menu-lang",
    callback: "tn|lang",
    visible: () => true,
  },
  {
    id: "help",
    order: 1000,
    labelKey: "tenants-help-menu-button",
    callback: "help|0|0",
    visible: () => true,
  },
];

async function menuKeyboard(
  ctx: BotContext,
  registry: MenuRegistry,
): Promise<InlineKeyboardMarkup> {
  const sections = registry.list();
  const visible = await Promise.all(sections.map((section) => section.visible(ctx)));
  const buttons: InlineKeyboardButton[] = [];
  for (const [index, section] of sections.entries()) {
    if (visible[index]) {
      buttons.push({ text: ctx.t(section.labelKey), callback_data: section.callback });
    }
  }
  const rows: InlineKeyboardButton[][] = [];
  for (let index = 0; index < buttons.length; index += 2) {
    rows.push(buttons.slice(index, index + 2));
  }
  return { inline_keyboard: rows };
}

/** `/start` without a payload and the "back" button open the main menu. */
export function createMainMenuComposer(registry: MenuRegistry): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.command("start", async (ctx, next) => {
    if (ctx.match.trim() !== "") return next();
    await renderMainMenu(ctx, registry);
  });
  composer.callbackQuery(MAIN_MENU_CALLBACK, async (ctx) => {
    await ctx.answerCallbackQuery();
    await renderMainMenu(ctx, registry);
  });
  return composer;
}

/** Sends the main menu, or edits the current message when it came from a button. */
export async function renderMainMenu(
  ctx: BotContext,
  registry: MenuRegistry,
  options: { readonly edit?: boolean } = {},
): Promise<void> {
  const text = ctx.t("tenants-menu-title", { username: ctx.botRecord.username });
  const reply_markup = await menuKeyboard(ctx, registry);
  if ((options.edit ?? true) && ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup });
      return;
    } catch (error) {
      ctx.log.debug({ telegram: describeTelegramError(error) }, "main menu not edited");
    }
  }
  await ctx.reply(text, { reply_markup });
}
