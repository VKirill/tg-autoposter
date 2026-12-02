import type { Conversation } from "@grammyjs/conversations";

import type {
  BotContext,
  BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import { parseReactions } from "../../models/reactions.js";
import type { TemplateConversationDeps } from "./signature-input.js";
import { conversationTools, MAX_ATTEMPTS, type TemplateConversationArg } from "./shared.js";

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
    await ctx.reply(t("templates-reactions-prompt"));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text.trim();
      if (text === "/cancel") {
        await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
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
