import type { Conversation } from "@grammyjs/conversations";

import type { I18n } from "../../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  type BotContext,
  type BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import type { PostsApi } from "../../../posts/index.js";
import { parseHiddenButtonText } from "../../models/interactions.js";
import { HIDDEN_TEXT_MAX_UNITS, type EntityJson } from "../../models/template-values.js";
import type { InteractionService } from "../../services/interaction-service.js";
import {
  cancelKeyboard,
  finishDialogCancel,
  interactionCancelData,
  interactionConversationTools,
  isDialogInput,
  isTextDialogInput,
  MAX_ATTEMPTS,
  type InteractionConversationArg,
} from "./shared.js";

export const HIDDEN_CONVERSATION = "templates-hidden-input";

export interface InteractionConversationDeps {
  readonly i18n: I18n;
  readonly interactions: InteractionService;
  readonly posts: Pick<PostsApi, "refreshPreview">;
  readonly logger: Logger;
}

function entitiesOf(message: { entities?: readonly unknown[] }): EntityJson[] {
  return (message.entities ?? []).map((entity) => {
    const value = entity as {
      type: string;
      offset: number;
      length: number;
      url?: string;
      language?: string;
      custom_emoji_id?: string;
      user?: { id: number };
    };
    return {
      type: value.type,
      offset: value.offset,
      length: value.length,
      ...(value.url ? { url: value.url } : {}),
      ...(value.language ? { language: value.language } : {}),
      ...(value.custom_emoji_id ? { custom_emoji_id: value.custom_emoji_id } : {}),
      ...(value.user ? { user: { id: value.user.id } } : {}),
    };
  });
}

/** Button label, then the hidden continuation as one formatted message. */
export function createHiddenConversation(deps: InteractionConversationDeps) {
  const log = deps.logger.child({ conversation: HIDDEN_CONVERSATION });
  return async function hiddenConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: InteractionConversationArg,
  ): Promise<void> {
    const { t, tenant, backKeyboard } = interactionConversationTools(deps.i18n, arg);

    const cancelData = interactionCancelData(arg, "ht");
    const promptKeyboard = cancelKeyboard(t, cancelData);

    let buttonText: string | null = null;
    await ctx.reply(t("templates-hidden-button-prompt"), { reply_markup: promptKeyboard });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isTextDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(
          answer,
          t,
          backKeyboard,
          "hidden-button-input",
          "post-interactions",
        );
        return;
      }
      const text = answer.message?.text?.trim() ?? "";
      if (text === "/cancel") {
        return;
      }
      const parsed = parseHiddenButtonText(text, t("templates-hidden-default-button"));
      if (parsed.ok) {
        buttonText = parsed.value;
        break;
      }
      log.debug({ attempt }, "hidden button input rejected");
      await answer.reply(t("templates-hidden-button-prompt"), { reply_markup: promptKeyboard });
    }
    if (buttonText === null) {
      await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
      return;
    }

    await ctx.reply(t("templates-hidden-content-prompt"), { reply_markup: promptKeyboard });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(
          answer,
          t,
          backKeyboard,
          "hidden-content-input",
          "post-interactions",
        );
        return;
      }
      const message = answer.message;
      if (!message) continue;
      if (message.text === "/cancel") {
        return;
      }
      if (message.text === undefined || message.text.length > HIDDEN_TEXT_MAX_UNITS) {
        log.debug({ attempt }, "hidden content input rejected");
        await answer.reply(t("templates-hidden-content-prompt"), { reply_markup: promptKeyboard });
        continue;
      }
      const content = { text: message.text, entities: entitiesOf(message) };
      const label = buttonText;
      const errorKey = await conversation.external(async () => {
        const saved = await deps.interactions.setHidden(
          tenant.tenantId,
          arg.postId,
          label,
          content,
        );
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
