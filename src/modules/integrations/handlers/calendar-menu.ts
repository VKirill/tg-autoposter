import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import {
  mainMenuRow,
  type BotContext,
  type PendingInputStore,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelCardSection, ChannelView, ChannelsApi } from "../../channels/index.js";
import type { CalendarSyncService } from "../services/calendar-sync-service.js";

export const GCAL_CONNECT_INPUT = "gcal-connect";
const CALENDAR_CALLBACK = /^gc\|(\d+)\|(.+)$/;

function cb(channelNo: number, arg: string): string {
  return encodeCallbackData("gc", channelNo, arg);
}

async function editOrReply(
  ctx: BotContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
): Promise<void> {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup });
      return;
    } catch (error) {
      if (error instanceof GrammyError && /message is not modified/i.test(error.description)) {
        return;
      }
      throw error;
    }
  }
  await ctx.reply(text, { reply_markup });
}

async function alertError(ctx: BotContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t(error.messageKey, error.params as never),
    show_alert: true,
  });
}

export interface CalendarMenuDeps {
  readonly calendar: CalendarSyncService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber" | "requirePermission">;
  readonly pendingInput: PendingInputStore;
}

function backRow(ctx: BotContext, channelNo: number) {
  return [
    {
      text: ctx.t("common-btn-back"),
      callback_data: encodeCallbackData("ch", channelNo, "card"),
    },
  ];
}

/** Channel-card UI for the owner's public Google Calendar (`gc|<channelNo>|<arg>`). */
export function registerCalendarMenu(composer: Composer<BotContext>, deps: CalendarMenuDeps): void {
  async function renderScreen(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
  ): Promise<void> {
    const back = backRow(ctx, channel.number);
    const mainMenu = mainMenuRow(ctx.t);
    if (!deps.calendar.isEnabled()) {
      await editOrReply(ctx, ctx.t("integrations-gcal-disabled"), {
        inline_keyboard: [back, mainMenu],
      });
      return;
    }

    const status = await deps.calendar.status(tenant, channel.id);
    if (!status.ok) {
      await alertError(ctx, status.error);
      return;
    }
    const link = status.value.link;
    const email = deps.calendar.serviceAccountEmail() ?? "";
    if (!link) {
      await editOrReply(ctx, ctx.t("integrations-gcal-instructions", { email }), {
        inline_keyboard: [
          [{ text: ctx.t("integrations-gcal-connect"), callback_data: cb(channel.number, "n") }],
          back,
          mainMenu,
        ],
      });
      return;
    }

    const text = link.lastError
      ? ctx.t("integrations-gcal-status-error", { title: link.calendarSummary, email })
      : ctx.t("integrations-gcal-status", {
          title: link.calendarSummary,
          time: link.lastSyncedAt
            ? DateTime.fromJSDate(link.lastSyncedAt)
                .setZone(channel.timezone)
                .setLocale(ctx.locale)
                .toFormat("dd.MM.yyyy HH:mm")
            : "—",
        });
    await editOrReply(ctx, text, {
      inline_keyboard: [
        [
          { text: ctx.t("integrations-gcal-sync-now"), callback_data: cb(channel.number, "s") },
          { text: ctx.t("integrations-gcal-other"), callback_data: cb(channel.number, "n") },
        ],
        [{ text: ctx.t("integrations-gcal-disconnect"), callback_data: cb(channel.number, "x") }],
        back,
        mainMenu,
      ],
    });
  }

  async function loadChannel(ctx: BotContext, tenant: TenantContext, channelNo: number) {
    const channel = await deps.channels.getChannelByNumber(tenant, channelNo);
    if (!channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found"), show_alert: true });
      return null;
    }
    return channel;
  }

  async function askForCalendar(ctx: BotContext, channel: ChannelView): Promise<void> {
    if (!ctx.from) return;
    await deps.pendingInput.set(ctx.botRecord.id, ctx.from.id, {
      kind: GCAL_CONNECT_INPUT,
      ref: channel.id,
    });
    const email = deps.calendar.serviceAccountEmail() ?? "";
    await ctx.reply(ctx.t("integrations-gcal-instructions", { email }), {
      reply_markup: {
        inline_keyboard: [
          [{ text: ctx.t("common-btn-cancel"), callback_data: cb(channel.number, "c") }],
        ],
      },
    });
  }

  composer.callbackQuery(CALENDAR_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const channelNo = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    const channel = await loadChannel(ctx, tenant, channelNo);
    if (!channel) return;

    if (arg === "v") {
      await ctx.answerCallbackQuery();
      await renderScreen(ctx, tenant, channel);
      return;
    }

    if (arg === "n") {
      if (!deps.calendar.isEnabled()) {
        await ctx.answerCallbackQuery({
          text: ctx.t("integrations-gcal-disabled"),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery();
      await askForCalendar(ctx, channel);
      return;
    }

    if (arg === "c") {
      await deps.pendingInput.clear(ctx.botRecord.id, ctx.from.id);
      await ctx.answerCallbackQuery();
      ctx.log.debug(
        { screen: "calendar-connect", origin: `channel:${channel.number}` },
        "integrations dialog cancelled",
      );
      await renderScreen(ctx, tenant, channel);
      return;
    }

    if (arg === "s") {
      const result = await deps.calendar.syncNow(tenant, channel.id);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("integrations-gcal-sync-now") });
      await renderScreen(ctx, tenant, channel);
      return;
    }

    if (arg === "x") {
      const status = await deps.calendar.status(tenant, channel.id);
      if (!status.ok) {
        await alertError(ctx, status.error);
        return;
      }
      const title = status.value.link?.calendarSummary ?? "";
      await ctx.answerCallbackQuery();
      await editOrReply(ctx, ctx.t("integrations-gcal-disconnect-confirm", { title }), {
        inline_keyboard: [
          [
            { text: ctx.t("integrations-gcal-disconnect"), callback_data: cb(channel.number, "X") },
            { text: ctx.t("common-btn-cancel"), callback_data: cb(channel.number, "v") },
          ],
        ],
      });
      return;
    }

    if (arg === "X") {
      const result = await deps.calendar.disconnect(tenant, channel.id);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      await renderScreen(ctx, tenant, channel);
      return;
    }

    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });

  composer.chatType("private").on("message:text", async (ctx, next) => {
    const botId = ctx.botRecord.id;
    const userId = ctx.from.id;
    const pending = await deps.pendingInput.peek(botId, userId);
    if (pending?.kind !== GCAL_CONNECT_INPUT || !pending.ref) return next();

    if (ctx.message.text.trim() === "/cancel") {
      await deps.pendingInput.clear(botId, userId);
      return;
    }
    if (!ctx.tenant || ctx.message.text.trim().startsWith("/")) return next();

    const input = ctx.message.text.trim();
    if (!deps.calendar.parseCalendarId(input)) {
      await ctx.reply(ctx.t("integrations-gcal-bad-id"));
      return;
    }

    await deps.pendingInput.take(botId, userId);
    const result = await deps.calendar.connect(ctx.tenant, { channelId: pending.ref, input });
    if (!result.ok) {
      await ctx.reply(ctx.t(result.error.messageKey, result.error.params as never));
      return;
    }
    await ctx.reply(ctx.t("integrations-gcal-connected", { title: result.value.calendarSummary }));
  });
}

/** The Google Calendar channel-card button registered by the integrations module. */
export function createCalendarCardSection(deps: CalendarMenuDeps): ChannelCardSection {
  return {
    id: "gcal",
    order: 50,
    labelKey: "integrations-gcal-card-button",
    callbackData: (channelNo) => cb(channelNo, "v"),
    async visible(ctx, channelId) {
      if (!deps.calendar.isEnabled() || !ctx.tenant) return false;
      return (await deps.channels.requirePermission(ctx.tenant, channelId, "manage_channel")).ok;
    },
  };
}
