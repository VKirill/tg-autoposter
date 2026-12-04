import type { Conversation } from "@grammyjs/conversations";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import { isValidTimeZone } from "../models/timezones.js";
import type { ChannelService } from "../services/channel-service.js";
import type { ChannelCardSections } from "./card-sections.js";
import { renderChannelCard } from "./channel-card.js";

export const TIMEZONE_CONVERSATION = "channels-timezone";
const MAX_ATTEMPTS = 3;

/** Everything the conversation needs; outer middleware does not run inside it. */
export interface TimezoneConversationArg {
  readonly channelId: string;
  readonly channelNumber: number;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantContext["role"];
}

/** Asks for an IANA time zone (up to 3 tries) and saves it for the channel. */
export function createTimezoneConversation(deps: {
  service: ChannelService;
  i18n: I18n;
  cardSections?: ChannelCardSections;
}) {
  return async function timezoneConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: TimezoneConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const tenant: TenantContext = {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    };
    const cancelData = encodeCallbackData("ch", arg.channelNumber, "tzx");
    const cardData = encodeCallbackData("ch", arg.channelNumber, "card");
    const backToCard = { inline_keyboard: [backRow(t, cardData)] };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(t("channels-timezone-ask"), {
      reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] },
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isDialogInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await answer.answerCallbackQuery();
        answer.log.debug(
          { screen: "timezone", origin: "manual-input" },
          "channels dialog cancelled",
        );
        await renderChannelCard(answer, deps, tenant, arg.channelId);
        return;
      }
      const text = answer.message?.text?.trim() ?? "";
      if (text === "/cancel") {
        return;
      }
      const valid = isValidTimeZone(text);
      answer.log.debug({ valid, attempt }, "timezone input");
      if (!valid) {
        await answer.reply(
          t("channels-timezone-invalid"),
          attempt === MAX_ATTEMPTS ? { reply_markup: backToCard } : {},
        );
        continue;
      }
      // Replays store this value, so return plain data only.
      const outcome = await conversation.external(async () => {
        const result = await deps.service.setTimezone(tenant, arg.channelId, text);
        return result.ok ? null : result.error.messageKey;
      });
      await answer.reply(t(outcome ?? "channels-timezone-saved"), { reply_markup: backToCard });
      return;
    }
  };
}
