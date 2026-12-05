import type { Conversation } from "@grammyjs/conversations";

import type { I18n } from "../../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  type BotContext,
  type BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import { SIGNATURE_MAX_UNITS, type EntityJson } from "../../models/template-values.js";
import type { TemplateService } from "../../services/template-service.js";
import {
  cancelKeyboard,
  conversationTools,
  finishDialogCancel,
  isDialogInput,
  MAX_ATTEMPTS,
  templateCancelData,
  type TemplateConversationArg,
} from "./shared.js";

export const SIGNATURE_CONVERSATION = "templates-signature-input";

export interface TemplateConversationDeps {
  readonly i18n: I18n;
  readonly templates: TemplateService;
  readonly logger: Logger;
}

/** The signature as one formatted text message; text and entities are stored. */
export function createSignatureConversation(deps: TemplateConversationDeps) {
  const log = deps.logger.child({ conversation: SIGNATURE_CONVERSATION });
  return async function signatureConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: TemplateConversationArg,
  ): Promise<void> {
    const { t, tenant, backKeyboard } = conversationTools(deps.i18n, arg);
    const cancelData = templateCancelData(arg, "sgx");
    await ctx.reply(t("templates-signature-prompt"), {
      reply_markup: cancelKeyboard(t, cancelData),
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(answer, t, backKeyboard, "signature-input", "template-menu");
        return;
      }
      const message = answer.message;
      if (!message) continue;
      if (message.text === "/cancel") {
        return;
      }
      if (message.text === undefined) {
        log.debug({ attempt }, "signature input rejected: not text");
        await answer.reply(t("templates-signature-text-only"));
        continue;
      }
      if (message.text.length > SIGNATURE_MAX_UNITS) {
        await answer.reply(t("templates-signature-too-long", { max: SIGNATURE_MAX_UNITS }));
        continue;
      }
      const entities: EntityJson[] = (message.entities ?? []).map((entity) => ({
        type: entity.type,
        offset: entity.offset,
        length: entity.length,
        ...("url" in entity && entity.url ? { url: entity.url } : {}),
        ...("language" in entity && entity.language ? { language: entity.language } : {}),
        ...("custom_emoji_id" in entity && entity.custom_emoji_id
          ? { custom_emoji_id: entity.custom_emoji_id }
          : {}),
        ...("user" in entity && entity.user ? { user: { id: entity.user.id } } : {}),
      }));
      const text = message.text;
      // Replays store this value, so return plain data only.
      const errorKey = await conversation.external(async () => {
        const result = await deps.templates.setSignature(tenant, arg.channelId, arg.profile, {
          text,
          entities,
        });
        return result.ok ? null : result.error.messageKey;
      });
      await answer.reply(t(errorKey ?? "templates-saved"), { reply_markup: backKeyboard });
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
  };
}
