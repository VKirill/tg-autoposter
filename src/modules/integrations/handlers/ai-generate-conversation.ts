import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { BotContext, BotConversationContext } from "../../../infrastructure/telegram/index.js";
import type { TenantContext, TenantRole } from "../../../shared/index.js";
import type { AiAssistantService } from "../services/ai-assistant-service.js";
import { errorSnapshot } from "./conversation-errors.js";

export const AI_GENERATE_CONVERSATION = "integrations-ai-generate";
const MAX_ATTEMPTS = 3;
const MAX_BRIEF_CHARS = 2000;

/** Plain data a conversation replay may serialize. */
export interface AiGenerateConversationArg {
  readonly channelId: string;
  readonly channelNo: number;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface AiGenerateConversationDeps {
  readonly assistant: AiAssistantService;
  readonly i18n: I18n;
}

function tools(i18n: I18n, arg: AiGenerateConversationArg) {
  const locale = i18n.locales.find((candidate) => candidate === arg.locale) ?? i18n.defaultLocale;
  const t = (key: string, params?: I18nParams) => i18n.t(locale, key, params);
  const tenant: TenantContext = {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
  const mainMenuKeyboard: InlineKeyboardMarkup = {
    inline_keyboard: [[{ text: t("common-btn-back"), callback_data: "mm|home" }]],
  };
  return { locale, t, tenant, mainMenuKeyboard };
}

/** Waits for the brief and enqueues generation outside the conversation replay. */
export function createAiGenerateConversation(deps: AiGenerateConversationDeps) {
  return async function aiGenerateConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: AiGenerateConversationArg,
  ): Promise<void> {
    const { t, tenant, mainMenuKeyboard } = tools(deps.i18n, arg);
    await ctx.reply(t("integrations-ai-brief-prompt"), { reply_markup: mainMenuKeyboard });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message");
      const brief = answer.message.text;
      if (brief === "/cancel") {
        await answer.reply(t("common-cancelled"), { reply_markup: mainMenuKeyboard });
        return;
      }
      if (brief === undefined) continue;
      if (brief.length > MAX_BRIEF_CHARS) {
        await answer.reply(t("integrations-ai-brief-too-long"));
        continue;
      }
      const error = await conversation.external(async () => {
        const result = await deps.assistant.requestGenerate(tenant, arg.channelId, brief.trim());
        return result.ok ? null : errorSnapshot(result.error);
      });
      if (error) {
        await answer.reply(t(error.messageKey, error.params as never), {
          reply_markup: mainMenuKeyboard,
        });
      }
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: mainMenuKeyboard });
  };
}
