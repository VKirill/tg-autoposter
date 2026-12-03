import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelCardSection, ChannelView, ChannelsApi } from "../../channels/index.js";
import type { FeedDetail } from "../models/calendar-feed.js";
import type { CalendarFeedService } from "../services/calendar-feed-service.js";

const CALENDAR_CALLBACK = /^ic\|(\d+)\|(.+)$/;

function cb(channelNo: number, arg: string): string {
  return encodeCallbackData("ic", channelNo, arg);
}

function detailKey(detail: FeedDetail): string {
  if (detail === "type") return "integrations-ics-detail-type";
  if (detail === "title") return "integrations-ics-detail-title";
  return "integrations-ics-detail-busy";
}

function detailFromArg(arg: string): FeedDetail | null {
  if (arg === "d.t") return "type";
  if (arg === "d.n") return "title";
  if (arg === "d.b") return "busy";
  return null;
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
  readonly calendarFeeds: CalendarFeedService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber" | "requirePermission">;
}

/** Channel-card UI for secret client calendar links (`ic|<channelNo>|<arg>`). */
export function registerCalendarMenu(composer: Composer<BotContext>, deps: CalendarMenuDeps): void {
  async function renderScreen(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
  ): Promise<void> {
    const back = [
      {
        text: ctx.t("common-btn-back"),
        callback_data: encodeCallbackData("ch", channel.number, "card"),
      },
    ];
    if (!deps.calendarFeeds.isEnabled()) {
      await editOrReply(ctx, ctx.t("integrations-ics-disabled"), { inline_keyboard: [back] });
      return;
    }

    const status = await deps.calendarFeeds.getStatus(tenant, channel.id);
    if (!status.ok) {
      await alertError(ctx, status.error);
      return;
    }
    const feed = status.value.feed;
    if (!feed) {
      await editOrReply(ctx, ctx.t("integrations-ics-none"), {
        inline_keyboard: [
          [{ text: ctx.t("integrations-ics-create"), callback_data: cb(channel.number, "n") }],
          back,
        ],
      });
      return;
    }

    const detail = ctx.t(detailKey(feed.detail));
    const date = DateTime.fromJSDate(feed.createdAt)
      .setZone(channel.timezone)
      .setLocale(ctx.locale)
      .toFormat("d LLL yyyy");
    const detailButtons = (
      [
        ["d.b", "busy"],
        ["d.t", "type"],
        ["d.n", "title"],
      ] as const
    ).map(([arg, value]) => ({
      text: `${feed.detail === value ? "✅ " : ""}${ctx.t(detailKey(value))}`,
      callback_data: cb(channel.number, arg),
    }));
    const rows: InlineKeyboardButton[][] = [
      detailButtons,
      [{ text: ctx.t("integrations-ics-regenerate"), callback_data: cb(channel.number, "n") }],
      [
        { text: "❔", callback_data: cb(channel.number, "h") },
        { text: ctx.t("integrations-ics-revoke"), callback_data: cb(channel.number, "r") },
      ],
      back,
    ];
    await editOrReply(ctx, ctx.t("integrations-ics-status", { date, detail }), {
      inline_keyboard: rows,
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

    if (arg === "o") {
      await ctx.answerCallbackQuery();
      await renderScreen(ctx, tenant, channel);
      return;
    }

    if (arg === "n") {
      const result = await deps.calendarFeeds.createLink(tenant, channel.id);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      await ctx.reply(ctx.t("integrations-ics-created", { url: result.value.url }));
      await renderScreen(ctx, tenant, channel);
      return;
    }

    const detail = detailFromArg(arg);
    if (detail) {
      const result = await deps.calendarFeeds.setDetail(tenant, channel.id, detail);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      await renderScreen(ctx, tenant, channel);
      return;
    }

    if (arg === "h") {
      await ctx.answerCallbackQuery();
      await editOrReply(ctx, ctx.t("integrations-ics-help"), {
        inline_keyboard: [
          [{ text: ctx.t("common-btn-back"), callback_data: cb(channel.number, "o") }],
        ],
      });
      return;
    }

    if (arg === "r") {
      await ctx.answerCallbackQuery();
      await editOrReply(ctx, ctx.t("integrations-ics-revoke-confirm"), {
        inline_keyboard: [
          [
            { text: ctx.t("integrations-ics-revoke"), callback_data: cb(channel.number, "R") },
            { text: ctx.t("common-btn-cancel"), callback_data: cb(channel.number, "o") },
          ],
        ],
      });
      return;
    }

    if (arg === "R") {
      const result = await deps.calendarFeeds.revoke(tenant, channel.id);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("integrations-ics-revoked") });
      await renderScreen(ctx, tenant, channel);
      return;
    }

    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}

/** The channel-card button registered by the integrations module. */
export function createCalendarCardSection(deps: CalendarMenuDeps): ChannelCardSection {
  return {
    id: "client-calendar",
    order: 50,
    labelKey: "integrations-ics-card-button",
    callbackData: (channelNo) => cb(channelNo, "o"),
    async visible(ctx, channelId) {
      if (!ctx.tenant) return false;
      return (await deps.channels.requirePermission(ctx.tenant, channelId, "manage_channel")).ok;
    },
  };
}
