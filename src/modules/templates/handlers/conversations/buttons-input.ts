import type { Conversation } from "@grammyjs/conversations";

import {
  answerStaleCallback,
  type BotContext,
  type BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import { formatButtonLines, parseButtonLines } from "../../models/button-lines.js";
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

export const BUTTONS_CONVERSATION = "templates-buttons-input";

const ISSUE_KEYS: Readonly<Record<string, string>> = {
  button_line_format: "templates-buttons-issue-format",
  button_text_length: "templates-buttons-issue-text",
  button_url_invalid: "templates-buttons-issue-url",
  button_row_too_long: "templates-buttons-issue-row",
  button_rows_too_many: "templates-buttons-issue-rows",
};

/** Template URL buttons as `Text - https://link` lines; issues are reported per line. */
export function createButtonsConversation(deps: TemplateConversationDeps) {
  const log = deps.logger.child({ conversation: BUTTONS_CONVERSATION });
  return async function buttonsConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: TemplateConversationArg,
  ): Promise<void> {
    const { t, tenant, backKeyboard } = conversationTools(deps.i18n, arg);
    const current = await conversation.external(async () => {
      const template = await deps.templates.getTemplate(tenant, arg.channelId, arg.profile);
      return formatButtonLines(template.buttons);
    });
    const cancelData = templateCancelData(arg, "btx");
    await ctx.reply(
      current === ""
        ? t("templates-buttons-prompt")
        : `${t("templates-buttons-prompt")}\n\n${current}`,
      { reply_markup: cancelKeyboard(t, cancelData) },
    );
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isTextDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(answer, t, backKeyboard, "buttons-input", "template-menu");
        return;
      }
      const text = answer.message?.text ?? "";
      if (text.trim() === "/cancel") {
        return;
      }
      const parsed = parseButtonLines(text);
      if (!parsed.ok) {
        log.debug({ attempt, issues: parsed.error.length }, "buttons input rejected");
        await answer.reply(
          parsed.error
            .map((issue) =>
              t("templates-buttons-issue", {
                line: issue.line,
                reason: t(ISSUE_KEYS[issue.code] ?? "templates-buttons-issue-format"),
              }),
            )
            .join("\n"),
        );
        continue;
      }
      const rows = parsed.value;
      const errorKey = await conversation.external(async () => {
        const result = await deps.templates.setButtons(tenant, arg.channelId, arg.profile, rows);
        return result.ok ? null : result.error.messageKey;
      });
      await answer.reply(t(errorKey ?? "templates-saved"), { reply_markup: backKeyboard });
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
  };
}
