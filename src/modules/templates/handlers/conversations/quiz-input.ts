import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardButton } from "grammy/types";

import type {
  BotContext,
  BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import { encodeCallbackData } from "../../../../shared/index.js";
import { parseQuizExplanation, parseQuizOptions } from "../../models/interactions.js";
import type { InteractionConversationDeps } from "./hidden-input.js";
import {
  interactionConversationTools,
  MAX_ATTEMPTS,
  type InteractionConversationArg,
} from "./shared.js";

export const QUIZ_CONVERSATION = "templates-quiz-input";

/** Options, the correct option as buttons, then an optional explanation. */
export function createQuizConversation(deps: InteractionConversationDeps) {
  const log = deps.logger.child({ conversation: QUIZ_CONVERSATION });
  return async function quizConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: InteractionConversationArg,
  ): Promise<void> {
    const { t, tenant, backKeyboard } = interactionConversationTools(deps.i18n, arg);

    let options: string[] | null = null;
    await ctx.reply(t("templates-quiz-options-prompt"));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text;
      if (text.trim() === "/cancel") {
        await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const parsed = parseQuizOptions(text);
      if (parsed.ok) {
        options = parsed.value;
        break;
      }
      log.debug({ attempt }, "quiz options input rejected");
      await answer.reply(t("templates-quiz-options-invalid"));
    }
    if (options === null) {
      await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
      return;
    }

    const rows: InlineKeyboardButton[][] = options.map((option, index) => [
      { text: option, callback_data: encodeCallbackData("qs", arg.postNumber, `c.${index}`) },
    ]);
    rows.push([
      {
        text: t("common-btn-cancel"),
        callback_data: encodeCallbackData("qs", arg.postNumber, "c.x"),
      },
    ]);
    await ctx.reply(t("templates-quiz-correct-prompt"), {
      reply_markup: { inline_keyboard: rows },
    });
    const choice = await conversation.waitForCallbackQuery(
      new RegExp(`^qs\\|${arg.postNumber}\\|c\\.(x|\\d+)$`),
      {
        otherwise: async (other) => {
          if (other.callbackQuery) await other.answerCallbackQuery();
        },
      },
    );
    const chosen = /c\.(x|\d+)$/.exec(choice.callbackQuery.data)?.[1] ?? "x";
    if (chosen === "x") {
      await choice.answerCallbackQuery();
      await choice.reply(t("common-cancelled"), { reply_markup: backKeyboard });
      return;
    }
    const correctIndex = Number(chosen);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      await choice.answerCallbackQuery({ text: t("common-error-expired") });
      return;
    }
    await choice.answerCallbackQuery();

    await choice.reply(t("templates-quiz-explanation-prompt"));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text;
      if (text.trim() === "/cancel") {
        await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const parsed = parseQuizExplanation(text);
      if (!parsed.ok) {
        log.debug({ attempt }, "quiz explanation input rejected");
        await answer.reply(t("templates-quiz-explanation-prompt"));
        continue;
      }
      const quiz = { options, correctIndex, explanation: parsed.value };
      const errorKey = await conversation.external(async () => {
        const saved = await deps.interactions.setQuiz(tenant.tenantId, arg.postId, quiz);
        return saved.ok ? null : "common-error-generic";
      });
      await answer.reply(t(errorKey ?? "templates-saved"), { reply_markup: backKeyboard });
      if (errorKey === null) {
        await conversation.external(() => deps.posts.refreshPreview(tenant, arg.postId));
      }
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
  };
}
