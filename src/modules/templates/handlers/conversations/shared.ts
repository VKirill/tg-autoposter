import type { I18n, I18nParams } from "../../../../infrastructure/i18n/index.js";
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
      [
        {
          text: t("templates-back"),
          callback_data: `tp|${arg.channelNo}|${arg.profile === "ad" ? "a" : "r"}.v`,
        },
      ],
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
    inline_keyboard: [
      [
        {
          text: t("common-btn-back"),
          callback_data: encodeCallbackData("p", arg.postNumber, "menu"),
        },
      ],
    ],
  };
  return { t, tenant, backKeyboard };
}
