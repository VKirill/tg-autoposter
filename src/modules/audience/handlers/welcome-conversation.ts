import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardButton } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext, type TenantRole } from "../../../shared/index.js";
import type { PostContentJson, PostsApi } from "../../posts/index.js";
import { WELCOME_DELAY_PRESETS } from "../models/join-flow.js";
import type { JoinSettingsService } from "../services/join-settings-service.js";

export const WELCOME_CONVERSATION = "audience-add-welcome";
const MAX_ATTEMPTS = 3;

/** Plain data the welcome conversation needs; conversations replay, so no live objects. */
export interface WelcomeConversationArg {
  readonly channelId: string;
  readonly channelNo: number;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface WelcomeConversationDeps {
  readonly i18n: I18n;
  readonly joinSettings: JoinSettingsService;
  readonly posts: Pick<PostsApi, "buildContentFromMessage">;
  readonly logger: Logger;
}

export function formatAudienceDelay(
  t: (key: string, params?: I18nParams) => string,
  seconds: number,
): string {
  if (seconds === 0) return t("audience-delay-none");
  if (seconds % 60 === 0) return t("audience-delay-minutes", { value: seconds / 60 });
  return t("audience-delay-seconds", { value: seconds });
}

/** Asks for one welcome message, then its delay, then saves it. */
export function createWelcomeConversation(deps: WelcomeConversationDeps) {
  const log = deps.logger.child({ conversation: WELCOME_CONVERSATION });
  return async function welcomeConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: WelcomeConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const tenant: TenantContext = {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    };
    const cancelData = encodeCallbackData("au", 0, "cx");
    const cancelButtons = cancelRow(t, cancelData);
    const backKeyboard = {
      inline_keyboard: [backRow(t, encodeCallbackData("au", arg.channelNo, "wl"))],
    };
    const cancelDialog = async (answer: BotConversationContext, screen: string): Promise<void> => {
      await answer.answerCallbackQuery();
      answer.log.debug({ screen, origin: "welcome-list" }, "audience dialog cancelled");
      await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
    };
    const isContentInput = (input: BotConversationContext): boolean =>
      input.message !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(t("audience-welcome-send-prompt"), {
      reply_markup: { inline_keyboard: [cancelButtons] },
    });

    let content: PostContentJson | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isContentInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await cancelDialog(answer, "welcome-content");
        return;
      }
      const message = answer.message;
      if (!message) continue;
      if (message.text === "/cancel") {
        return;
      }
      if (message.media_group_id) {
        log.debug({ attempt }, "welcome input rejected: album");
        await answer.reply(t("audience-welcome-album-unsupported"), {
          reply_markup: { inline_keyboard: [cancelButtons] },
        });
        continue;
      }
      // Replays store this value, so return plain data only.
      const built = await conversation.external(() =>
        deps.posts.buildContentFromMessage(
          message as unknown as Parameters<PostsApi["buildContentFromMessage"]>[0],
        ),
      );
      if (!built.ok) {
        log.debug({ attempt }, "welcome input rejected: unsupported");
        await answer.reply(t("audience-welcome-send-prompt"), {
          reply_markup: { inline_keyboard: [cancelButtons] },
        });
        continue;
      }
      content = built.value;
      break;
    }
    if (!content) {
      await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
      return;
    }

    const delayRows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < WELCOME_DELAY_PRESETS.length; index += 3) {
      delayRows.push(
        WELCOME_DELAY_PRESETS.slice(index, index + 3).map((seconds) => ({
          text: formatAudienceDelay(t, seconds),
          callback_data: encodeCallbackData("au", arg.channelNo, `wt.0.${seconds}`),
        })),
      );
    }
    delayRows.push(cancelButtons);
    await ctx.reply(t("audience-welcome-delay-prompt"), {
      reply_markup: { inline_keyboard: delayRows },
    });
    const choice = await conversation.waitForCallbackQuery(
      new RegExp(`^au\\|(?:0\\|cx|${arg.channelNo}\\|wt\\.0\\.\\d+)$`),
      { otherwise: answerStaleCallback },
    );
    if (choice.callbackQuery.data === cancelData) {
      await cancelDialog(choice, "welcome-delay");
      return;
    }
    const seconds = Number(/wt\.0\.(\d+)$/.exec(choice.callbackQuery.data)?.[1] ?? 0);
    await choice.answerCallbackQuery();

    type SaveOutcome =
      | { readonly ok: true; readonly position: number }
      | { readonly ok: false; readonly errorKey: string; readonly params: I18nParams };
    const saved: SaveOutcome = await conversation.external(async () => {
      const result = await deps.joinSettings.addWelcome(tenant, arg.channelId, content, seconds);
      if (!result.ok) {
        return {
          ok: false,
          errorKey: result.error.messageKey,
          params: result.error.params as I18nParams,
        };
      }
      return { ok: true, position: result.value.position };
    });
    if (!saved.ok) {
      await choice.reply(t(saved.errorKey, saved.params), { reply_markup: backKeyboard });
      return;
    }
    await choice.reply(t("audience-welcome-saved", { position: saved.position }), {
      reply_markup: backKeyboard,
    });
  };
}
