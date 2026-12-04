import type { Conversation } from "@grammyjs/conversations";

import {
  answerStaleCallback,
  type BotContext,
  type BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import { parseReactions } from "../../models/reactions.js";
import type { TemplateConversationDeps } from "./signature-input.js";
import {
  cancelKeyboard,
  conversationTools,
  finishDialogCancel,
  isTextDialogInput,
  MAX_ATTEMPTS,
  templateCancelData,
  type TemplateConversationArg,
} from "./shared.js";

export const REACTIONS_CONVERSATION = "templates-reactions-input";

/** Up to 8 emoji for reaction buttons. */
export function createReactionsConversation(deps: TemplateConversationDeps) {
  const log = deps.logger.child({ conversation: REACTIONS_CONVERSATION });
  return async function reactionsConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: TemplateConversationArg,
  ): Promise<void> {
    const { t, tenant, backKeyboard } = conversationTools(deps.i18n, arg);
    const cancelData = templateCancelData(arg, "rxx");
    await ctx.reply(t("templates-reactions-prompt"), {
      reply_markup: cancelKeyboard(t, cancelData),
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isTextDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(answer, t, backKeyboard, "reactions-input", "template-menu");
        return;
      }
      const text = answer.message?.text?.trim() ?? "";
      if (text === "/cancel") {
        return;
      }
      const parsed = parseReactions(text);
      if (!parsed.ok) {
        log.debug({ attempt }, "reactions input rejected");
        await answer.reply(t("templates-reactions-invalid"));
        continue;
      }
      const emojis = parsed.value;
      const errorKey = await conversation.external(async () => {
        const result = await deps.templates.setReactions(
          tenant,
          arg.channelId,
          arg.profile,
          emojis,
        );
        return result.ok ? null : result.error.messageKey;
      });
      await answer.reply(t(errorKey ?? "templates-saved"), { reply_markup: backKeyboard });
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
  };
}
