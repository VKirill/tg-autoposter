import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardButton } from "grammy/types";

import {
  answerStaleCallback,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import { encodeCallbackData } from "../../../../shared/index.js";
import { parseQuizExplanation, parseQuizOptions } from "../../models/interactions.js";
import type { InteractionConversationDeps } from "./hidden-input.js";
import {
  cancelKeyboard,
  finishDialogCancel,
  interactionCancelData,
  interactionConversationTools,
  isTextDialogInput,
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

    const cancelData = interactionCancelData(arg, "qs");
    const promptKeyboard = cancelKeyboard(t, cancelData);

    let options: string[] | null = null;
    await ctx.reply(t("templates-quiz-options-prompt"), { reply_markup: promptKeyboard });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isTextDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(
          answer,
          t,
          backKeyboard,
          "quiz-options-input",
          "post-interactions",
        );
        return;
      }
      const text = answer.message?.text ?? "";
      if (text.trim() === "/cancel") {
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
    rows.push(cancelRow(t, encodeCallbackData("qs", arg.postNumber, "c.x")));
    await ctx.reply(t("templates-quiz-correct-prompt"), {
      reply_markup: { inline_keyboard: rows },
    });
    const choice = await conversation.waitForCallbackQuery(
      new RegExp(`^qs\\|${arg.postNumber}\\|c\\.(x|\\d+)$`),
      { otherwise: answerStaleCallback },
    );
    const chosen = /c\.(x|\d+)$/.exec(choice.callbackQuery.data)?.[1] ?? "x";
    if (chosen === "x") {
      await choice.answerCallbackQuery();
      choice.log.debug(
        { screen: "quiz-correct-choice", origin: "post-interactions" },
        "templates dialog cancelled",
      );
      await choice.reply(t("common-cancelled"), { reply_markup: backKeyboard });
      return;
    }
    const correctIndex = Number(chosen);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      await choice.answerCallbackQuery({ text: t("common-error-expired") });
      await choice.reply(t("common-error-expired"), { reply_markup: backKeyboard });
      return;
    }
    await choice.answerCallbackQuery();

    await choice.reply(t("templates-quiz-explanation-prompt"), { reply_markup: promptKeyboard });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isTextDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(
          answer,
          t,
          backKeyboard,
          "quiz-explanation-input",
          "post-interactions",
        );
        return;
      }
      const text = answer.message?.text ?? "";
      if (text.trim() === "/cancel") {
        return;
      }
      const parsed = parseQuizExplanation(text);
      if (!parsed.ok) {
        log.debug({ attempt }, "quiz explanation input rejected");
        await answer.reply(t("templates-quiz-explanation-prompt"), {
          reply_markup: promptKeyboard,
        });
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
