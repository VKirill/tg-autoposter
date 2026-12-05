import { GrammyError } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { BotConversationContext } from "../../../infrastructure/telegram/index.js";
import type { TenantDirectory } from "../types.js";

/** `@username`, else the first name, else the numeric id. */
export async function displayName(
  directory: TenantDirectory,
  telegramUserId: number,
): Promise<string> {
  const user = await directory.describeUser(telegramUserId);
  if (user?.username) return `@${user.username}`;
  return user?.firstName ?? String(telegramUserId);
}

/** Formats a date in a time zone, in the user's language. */
export function formatDateTime(date: Date, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Escapes user text (chat titles, names) for Telegram HTML messages. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Edits the menu message in place; a button press without a message gets a new one. */
export async function showMenu(
  ctx: BotConversationContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
  options: { readonly html?: boolean } = {},
): Promise<void> {
  const format = options.html ? { parse_mode: "HTML" as const } : {};
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup, ...format });
      return;
    } catch (error) {
      if (error instanceof GrammyError && /message is not modified/i.test(error.description)) {
        return;
      }
      throw error;
    }
  }
  await ctx.reply(text, { reply_markup, ...format });
}
