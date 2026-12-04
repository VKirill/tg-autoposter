import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { I18nParams } from "../i18n/index.js";
import type { BotConversationContext } from "./context.js";

/** Callback of the "back to the main menu" button. */
export const MAIN_MENU_CALLBACK = "mm|home";
export const CANCEL_CALLBACK = "mm|cancel";

export type NavigationTranslate = (key: string, params?: I18nParams) => string;

export function mainMenuButton(t: NavigationTranslate): InlineKeyboardButton {
  return { text: t("common-btn-main-menu"), callback_data: MAIN_MENU_CALLBACK };
}

export function mainMenuRow(t: NavigationTranslate): InlineKeyboardButton[] {
  return [mainMenuButton(t)];
}

export function cancelRow(
  t: NavigationTranslate,
  callback: string = CANCEL_CALLBACK,
): InlineKeyboardButton[] {
  return [{ text: t("common-btn-cancel"), callback_data: callback }];
}

export function backRow(
  t: NavigationTranslate,
  callback: string,
  labelKey: string = "common-btn-back",
): InlineKeyboardButton[] {
  return [{ text: t(labelKey), callback_data: callback }];
}

export function withMainMenu(
  markup: InlineKeyboardMarkup,
  t: NavigationTranslate,
): InlineKeyboardMarkup {
  const present = markup.inline_keyboard.some((row) =>
    row.some((button) => "callback_data" in button && button.callback_data === MAIN_MENU_CALLBACK),
  );
  if (present) return markup;
  return { ...markup, inline_keyboard: [...markup.inline_keyboard, mainMenuRow(t)] };
}

export async function answerStaleCallback(ctx: BotConversationContext): Promise<void> {
  const callbackQuery = ctx.callbackQuery;
  if (!callbackQuery) return;
  const data = callbackQuery.data;
  const dataPrefix = data?.includes("|") ? data.split("|", 1)[0] : "unknown";
  ctx.log.debug({ dataPrefix }, "stale button during dialog");
  await ctx.answerCallbackQuery({ text: ctx.t("common-dialog-active") }).catch(() => undefined);
}
