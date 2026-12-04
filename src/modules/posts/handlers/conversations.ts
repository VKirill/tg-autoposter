import type { Conversation } from "@grammyjs/conversations";

import type { I18n, I18nParams, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import {
  encodeCallbackData,
  type Clock,
  type TenantContext,
  type TenantRole,
} from "../../../shared/index.js";
import { parseDateTime } from "../models/datetime-parser.js";
import { parseSlotSpec } from "../models/slot-spec.js";
import { errorParams } from "../services/post-errors.js";
import type { ScheduleService } from "../services/schedule-service.js";
import type { SlotService } from "../services/slot-service.js";

export const DATETIME_CONVERSATION = "posts-datetime";
export const SLOT_ADD_CONVERSATION = "posts-slot-add";
const MAX_ATTEMPTS = 3;

export type ScheduleOrigin = "menu" | "card";

interface ActorArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface DateTimeConversationArg extends ActorArg {
  readonly postId: string;
  readonly postNumber: number;
  readonly timezone: string;
  readonly origin: ScheduleOrigin;
}

export interface SlotAddConversationArg extends ActorArg {
  readonly channelNo: number;
}

export interface ConversationDeps {
  readonly i18n: I18n;
  readonly schedule: ScheduleService;
  readonly slots: SlotService;
  readonly logger: Logger;
  readonly clock: Clock;
  /** `🗓 /postN scheduled for …` text for a scheduled post. */
  scheduledText(
    locale: Locale,
    post: { number: number; publishAt: Date | null; channelId: string | null },
    tenant: TenantContext,
  ): Promise<string>;
  /** Redraws the screen the date/time dialog came from. */
  renderScheduleOrigin?(
    ctx: BotConversationContext,
    tenant: TenantContext,
    arg: DateTimeConversationArg,
  ): Promise<void>;
  /** Redraws the slots screen the add-slot dialog came from. */
  renderSlotsOrigin?(
    ctx: BotConversationContext,
    tenant: TenantContext,
    channelNo: number,
  ): Promise<void>;
}

function actorOf(arg: ActorArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

function translator(i18n: I18n, raw: string) {
  const locale = i18n.locales.find((l) => l === raw) ?? i18n.defaultLocale;
  return { locale, t: (key: string, params?: I18nParams) => i18n.t(locale, key, params) };
}

/** Free-text date and time for a post, read in the channel time zone (up to 3 tries). */
export function createDateTimeConversation(deps: ConversationDeps) {
  const log = deps.logger.child({ conversation: DATETIME_CONVERSATION });
  return async function dateTimeConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: DateTimeConversationArg,
  ): Promise<void> {
    const { locale, t } = translator(deps.i18n, arg.locale);
    const tenant = actorOf(arg);
    const cancelData = encodeCallbackData("p", arg.postNumber, "dtx");
    const originData = encodeCallbackData(
      "p",
      arg.postNumber,
      arg.origin === "card" ? "card" : "menu",
    );
    const backKeyboard = { inline_keyboard: [backRow(t, originData)] };
    const resultKeyboard = {
      inline_keyboard: [
        [
          {
            text: t("posts-lifecycle-open-post"),
            callback_data: encodeCallbackData("p", arg.postNumber, "card"),
          },
        ],
        backRow(t, originData),
      ],
    };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(t("posts-datetime-ask", { timezone: arg.timezone }), {
      reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] },
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isDialogInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await answer.answerCallbackQuery();
        answer.log.debug(
          { screen: "datetime-input", origin: arg.origin },
          "posts dialog cancelled",
        );
        if (deps.renderScheduleOrigin) await deps.renderScheduleOrigin(answer, tenant, arg);
        else await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const text = (answer.message?.text ?? "").trim();
      if (text === "/cancel") {
        return;
      }
      const now = await conversation.external(() => deps.clock.nowMs());
      const parsed = parseDateTime(text, { now: new Date(now), timezone: arg.timezone });
      log.debug(
        { ok: parsed.ok, code: parsed.ok ? null : parsed.error.code, attempt },
        "datetime input",
      );
      if (!parsed.ok) {
        await answer.reply(
          t(`posts-datetime-${parsed.error.code}`),
          attempt === MAX_ATTEMPTS ? { reply_markup: backKeyboard } : {},
        );
        continue;
      }
      const at = parsed.value;
      // Replays store this value, so return plain data only.
      const reply = await conversation.external(async () => {
        const result = await deps.schedule.scheduleAt(tenant, arg.postId, at);
        if (!result.ok) return t(result.error.messageKey, errorParams(result.error));
        return deps.scheduledText(locale, result.value, tenant);
      });
      await answer.reply(reply, { reply_markup: resultKeyboard });
      return;
    }
  };
}

/** `<days> <times> [ad]` slot specification for a channel (up to 3 tries). */
export function createSlotAddConversation(deps: ConversationDeps) {
  const log = deps.logger.child({ conversation: SLOT_ADD_CONVERSATION });
  return async function slotAddConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: SlotAddConversationArg,
  ): Promise<void> {
    const { t } = translator(deps.i18n, arg.locale);
    const tenant = actorOf(arg);
    const cancelData = encodeCallbackData("sl", arg.channelNo, "adx");
    const backKeyboard = {
      inline_keyboard: [backRow(t, encodeCallbackData("sl", arg.channelNo, "show"))],
    };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(t("posts-slots-ask"), {
      reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] },
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isDialogInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await answer.answerCallbackQuery();
        answer.log.debug(
          { screen: "slots-add", origin: `channel:${arg.channelNo}` },
          "posts dialog cancelled",
        );
        if (deps.renderSlotsOrigin) await deps.renderSlotsOrigin(answer, tenant, arg.channelNo);
        else await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const text = (answer.message?.text ?? "").trim();
      if (text === "/cancel") {
        return;
      }
      const spec = parseSlotSpec(text);
      log.debug({ ok: spec.ok, attempt }, "slot spec input");
      if (!spec.ok) {
        await answer.reply(
          t("posts-slot-spec-invalid"),
          attempt === MAX_ATTEMPTS ? { reply_markup: backKeyboard } : {},
        );
        continue;
      }
      const value = spec.value;
      const reply = await conversation.external(async () => {
        const result = await deps.slots.addSlots(tenant, arg.channelNo, value);
        return result.ok
          ? t("posts-slots-added", { count: result.value.added })
          : t(result.error.messageKey, errorParams(result.error));
      });
      await answer.reply(reply, { reply_markup: backKeyboard });
      return;
    }
  };
}
