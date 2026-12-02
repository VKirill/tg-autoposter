import type { Conversation } from "@grammyjs/conversations";

import type { I18n, I18nParams, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotContext, BotConversationContext } from "../../../infrastructure/telegram/index.js";
import type { Clock, TenantContext, TenantRole } from "../../../shared/index.js";
import { parseDateTime } from "../models/datetime-parser.js";
import { parseSlotSpec } from "../models/slot-spec.js";
import { errorParams } from "../services/post-errors.js";
import type { ScheduleService } from "../services/schedule-service.js";
import type { SlotService } from "../services/slot-service.js";

export const DATETIME_CONVERSATION = "posts-datetime";
export const SLOT_ADD_CONVERSATION = "posts-slot-add";
const MAX_ATTEMPTS = 3;

interface ActorArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface DateTimeConversationArg extends ActorArg {
  readonly postId: string;
  readonly timezone: string;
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
  /** `🗓 /postN запланирован на …` text for a scheduled post. */
  scheduledText(
    locale: Locale,
    post: { number: number; publishAt: Date | null; channelId: string | null },
    tenant: TenantContext,
  ): Promise<string>;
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
    await ctx.reply(t("posts-datetime-ask", { timezone: arg.timezone }));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text.trim();
      if (text === "/cancel") {
        await answer.reply(t("common-cancelled"));
        return;
      }
      const now = await conversation.external(() => deps.clock.nowMs());
      const parsed = parseDateTime(text, { now: new Date(now), timezone: arg.timezone });
      log.debug(
        { ok: parsed.ok, code: parsed.ok ? null : parsed.error.code, attempt },
        "datetime input",
      );
      if (!parsed.ok) {
        await answer.reply(t(`posts-datetime-${parsed.error.code}`));
        continue;
      }
      const at = parsed.value;
      // Replays store this value, so return plain data only.
      const reply = await conversation.external(async () => {
        const result = await deps.schedule.scheduleAt(tenant, arg.postId, at);
        if (!result.ok) return t(result.error.messageKey, errorParams(result.error));
        return deps.scheduledText(locale, result.value, tenant);
      });
      await answer.reply(reply);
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
    await ctx.reply(t("posts-slots-ask"));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text.trim();
      if (text === "/cancel") {
        await answer.reply(t("common-cancelled"));
        return;
      }
      const spec = parseSlotSpec(text);
      log.debug({ ok: spec.ok, attempt }, "slot spec input");
      if (!spec.ok) {
        await answer.reply(t("posts-slot-spec-invalid"));
        continue;
      }
      const value = spec.value;
      const reply = await conversation.external(async () => {
        const result = await deps.slots.addSlots(tenant, arg.channelNo, value);
        return result.ok
          ? t("posts-slots-added", { count: result.value.added })
          : t(result.error.messageKey, errorParams(result.error));
      });
      await answer.reply(reply);
      return;
    }
  };
}
