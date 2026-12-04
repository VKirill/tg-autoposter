import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../../infrastructure/i18n/index.js";
import {
  backRow,
  cancelRow,
  type BotConversationContext,
  type NavigationTranslate,
} from "../../../../infrastructure/telegram/index.js";
import {
  encodeCallbackData,
  type TenantContext,
  type TenantRole,
} from "../../../../shared/index.js";
import type { TemplateProfile } from "../../models/template-values.js";

/** Plain data a template conversation needs; conversations replay, so no live objects. */
export interface TemplateConversationArg {
  readonly channelId: string;
  readonly channelNo: number;
  readonly profile: TemplateProfile;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

/** Plain data of a hidden-text or quiz conversation. */
export interface InteractionConversationArg {
  readonly postId: string;
  readonly postNumber: number;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export const MAX_ATTEMPTS = 3;

export function templateCancelData(arg: TemplateConversationArg, action: string): string {
  return encodeCallbackData("tp", arg.channelNo, `${arg.profile === "ad" ? "a" : "r"}.${action}`);
}

export function interactionCancelData(
  arg: InteractionConversationArg,
  prefix: "ht" | "qs",
): string {
  return encodeCallbackData(prefix, arg.postNumber, "cx");
}

export function cancelKeyboard(t: NavigationTranslate, cancelData: string): InlineKeyboardMarkup {
  return { inline_keyboard: [cancelRow(t, cancelData)] };
}

export function isDialogInput(input: BotConversationContext, cancelData: string): boolean {
  return input.message !== undefined || input.callbackQuery?.data === cancelData;
}

export function isTextDialogInput(input: BotConversationContext, cancelData: string): boolean {
  return input.message?.text !== undefined || input.callbackQuery?.data === cancelData;
}

export async function finishDialogCancel(
  answer: BotConversationContext,
  t: NavigationTranslate,
  backKeyboard: InlineKeyboardMarkup,
  screen: string,
  origin: string,
): Promise<void> {
  await answer.answerCallbackQuery();
  answer.log.debug({ screen, origin }, "templates dialog cancelled");
  await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
}

export function conversationTools(i18n: I18n, arg: TemplateConversationArg) {
  const locale = i18n.locales.find((l) => l === arg.locale) ?? i18n.defaultLocale;
  const t = (key: string, params?: I18nParams) => i18n.t(locale, key, params);
  const tenant: TenantContext = {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
  const backKeyboard = {
    inline_keyboard: [
      backRow(t, `tp|${arg.channelNo}|${arg.profile === "ad" ? "a" : "r"}.v`, "templates-back"),
    ],
  };
  return { t, tenant, backKeyboard };
}

export function interactionConversationTools(i18n: I18n, arg: InteractionConversationArg) {
  const locale = i18n.locales.find((l) => l === arg.locale) ?? i18n.defaultLocale;
  const t = (key: string, params?: I18nParams) => i18n.t(locale, key, params);
  const tenant: TenantContext = {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
  const backKeyboard = {
    inline_keyboard: [backRow(t, encodeCallbackData("p", arg.postNumber, "menu"))],
  };
  return { t, tenant, backKeyboard };
}
