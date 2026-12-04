import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import {
  backRow,
  MAIN_MENU_CALLBACK,
  type BotContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { BroadcastStatus } from "../models/broadcast.js";
import type { BroadcastRow } from "../schema.js";
import type { BroadcastService } from "../services/broadcast-service.js";
import { BROADCAST_CONVERSATION, type BroadcastConversationArg } from "./broadcast-conversation.js";

const BROADCAST_CALLBACK = /^bc\|(\d+)\|(.*)$/;
const PAGE_SIZE = 10;

function cb(shortId: number, arg: string): string {
  return encodeCallbackData("bc", shortId, arg);
}

export function formatBroadcastWhen(date: Date, locale: string, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: timezone })
    .setLocale(locale)
    .toFormat("ccc d LLL HH:mm");
}

function statusLabel(ctx: BotContext, status: BroadcastStatus): string {
  return ctx.t(`audience-broadcast-status-${status}`);
}

async function alert(ctx: BotContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t(error.messageKey, error.params as never),
    show_alert: true,
  });
}

async function showMenu(
  ctx: BotContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
): Promise<void> {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup });
      return;
    } catch {
      // Message content unchanged or too old: fall through to a fresh message.
    }
  }
  await ctx.reply(text, { reply_markup });
}

export interface BroadcastMenuDeps {
  readonly broadcasts: BroadcastService;
  readonly channels: Pick<ChannelsApi, "getChannel">;
}

/** `/broadcast`, the list, cards and cancellation confirmations. */
export function registerBroadcastMenu(
  composer: Composer<BotContext>,
  deps: BroadcastMenuDeps,
): void {
  const { broadcasts } = deps;

  async function renderList(ctx: BotContext, tenant: TenantContext, page: number): Promise<void> {
    const rows = await broadcasts.listRecent(tenant, page, PAGE_SIZE);
    const lines = [ctx.t("audience-broadcast-list")];
    const buttons: InlineKeyboardButton[][] = rows.map((broadcast) => [
      {
        text: ctx.t("audience-broadcast-list-item", {
          number: broadcast.number,
          status: statusLabel(ctx, broadcast.status),
          sent: broadcast.sent,
          total: broadcast.total,
        }),
        callback_data: cb(broadcast.number, "o"),
      },
    ]);
    const paging: InlineKeyboardButton[] = [];
    if (page > 0) paging.push({ text: "‹", callback_data: cb(0, `l.${page - 1}`) });
    if (rows.length === PAGE_SIZE) {
      paging.push({ text: "›", callback_data: cb(0, `l.${page + 1}`) });
    }
    if (paging.length > 0) buttons.push(paging);
    buttons.push([{ text: ctx.t("audience-broadcast-new"), callback_data: cb(0, "n") }]);
    buttons.push([{ text: ctx.t("common-btn-back"), callback_data: MAIN_MENU_CALLBACK }]);
    await showMenu(ctx, lines.join("\n"), { inline_keyboard: buttons });
  }

  async function loadCard(
    ctx: BotContext,
    tenant: TenantContext,
    number: number,
  ): Promise<BroadcastRow | null> {
    const card = await broadcasts.card(tenant, number);
    if (!card.ok) {
      await alert(ctx, card.error);
      return null;
    }
    return card.value;
  }

  async function renderCard(
    ctx: BotContext,
    tenant: TenantContext,
    broadcast: BroadcastRow,
  ): Promise<void> {
    const firstChannelId = broadcast.channelIds[0];
    const channel = firstChannelId ? await deps.channels.getChannel(tenant, firstChannelId) : null;
    const timezone = channel?.timezone ?? "UTC";
    const when = broadcast.sendAt
      ? formatBroadcastWhen(broadcast.sendAt, ctx.locale, timezone)
      : ctx.t("audience-broadcast-now");
    const rows: InlineKeyboardButton[][] = [];
    if (broadcast.status === "scheduled" || broadcast.status === "sending") {
      rows.push([
        { text: ctx.t("audience-broadcast-cancel"), callback_data: cb(broadcast.number, "x") },
      ]);
    }
    rows.push([{ text: ctx.t("common-btn-back"), callback_data: cb(0, "l.0") }]);
    await showMenu(
      ctx,
      ctx.t("audience-broadcast-card", {
        number: broadcast.number,
        status: statusLabel(ctx, broadcast.status),
        sent: broadcast.sent,
        total: broadcast.total,
        when,
      }),
      { inline_keyboard: rows },
    );
  }

  composer.chatType("private").command("broadcast", async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.reply(ctx.t("common-error-forbidden"));
      return;
    }
    await renderList(ctx, tenant, 0);
  });

  composer.callbackQuery(BROADCAST_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";

    if (number === 0 && arg === "cx") {
      await ctx.answerCallbackQuery();
      await ctx.conversation.exit(BROADCAST_CONVERSATION).catch(() => undefined);
      ctx.log.debug(
        { screen: "broadcast-cancel-fallback", origin: "broadcast-list" },
        "audience dialog cancelled",
      );
      await ctx.reply(ctx.t("common-cancelled"), {
        reply_markup: { inline_keyboard: [backRow(ctx.t, cb(0, "l.0"))] },
      });
      return;
    }

    if (number === 0 && arg === "n") {
      const channels = await broadcasts.listChannelsForBroadcast(tenant);
      if (channels.length === 0) {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
        return;
      }
      await ctx.answerCallbackQuery();
      const conversationArg: BroadcastConversationArg = {
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(BROADCAST_CONVERSATION, conversationArg);
      return;
    }

    const list = /^l\.(\d+)$/.exec(arg);
    if (number === 0 && list) {
      await ctx.answerCallbackQuery();
      await renderList(ctx, tenant, Number(list[1]));
      return;
    }

    if (number === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    if (arg === "o") {
      const broadcast = await loadCard(ctx, tenant, number);
      if (!broadcast) return;
      await ctx.answerCallbackQuery();
      await renderCard(ctx, tenant, broadcast);
      return;
    }

    if (arg === "x") {
      const broadcast = await loadCard(ctx, tenant, number);
      if (!broadcast) return;
      await ctx.answerCallbackQuery();
      await showMenu(ctx, ctx.t("audience-broadcast-cancel-confirm", { number }), {
        inline_keyboard: [
          [
            { text: ctx.t("audience-broadcast-cancel"), callback_data: cb(number, "X") },
            { text: ctx.t("common-btn-cancel"), callback_data: cb(number, "o") },
          ],
        ],
      });
      return;
    }

    if (arg === "X") {
      const before = await loadCard(ctx, tenant, number);
      if (!before) return;
      const result = await broadcasts.cancel(tenant, number);
      if (!result.ok) return alert(ctx, result.error);
      await ctx.answerCallbackQuery({
        text: ctx.t("audience-broadcast-cancelled", { number, sent: before.sent }),
      });
      const after = await broadcasts.card(tenant, number);
      if (after.ok) await renderCard(ctx, tenant, after.value);
      return;
    }

    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
