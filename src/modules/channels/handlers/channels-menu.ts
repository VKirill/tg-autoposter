import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import {
  CORE_ACTIONS,
  OPTIONAL_ACTIONS,
  allowedActions,
  type ChannelAction,
} from "../models/channel-rights.js";
import { COMMON_TIMEZONES, formatUtcOffset } from "../models/timezones.js";
import type { ChannelView } from "../types.js";
import { sendAddChatPrompt } from "./add-channel.js";
import type { ChannelHandlerDeps } from "./composer.js";
import { isTenantAdmin } from "./composer.js";
import { escapeHtml, formatDateTime, showMenu } from "./display.js";
import { TIMEZONE_CONVERSATION, type TimezoneConversationArg } from "./timezone-conversation.js";

const PAGE_SIZE = 8;
const CHANNEL_CALLBACK = /^ch\|(\d+)\|(.+)$/;

function cb(channelNumber: number, arg: string): string {
  return encodeCallbackData("ch", channelNumber, arg);
}

const KIND_ICONS: Readonly<Record<ChannelView["kind"], string>> = {
  channel: "📢",
  group: "👥",
  supergroup: "👥",
  forum: "🗂",
};

function statusIcon(channel: ChannelView): string {
  if (!channel.isActive) return channel.deactivatedReason === "pending_approval" ? "⏳" : "⛔";
  return allowedActions(channel.kind, channel.rights).has("publish") ? "✅" : "⚠️";
}

/** `/channels`, the channel list and card, time zone, disconnect and reconnect. */
export function registerChannelsMenu(
  composer: Composer<BotContext>,
  deps: ChannelHandlerDeps,
): void {
  const { service, team } = deps;

  async function renderList(ctx: BotContext, tenant: TenantContext, page: number): Promise<void> {
    const channels = await team.listVisibleChannels(tenant);
    const pages = Math.max(1, Math.ceil(channels.length / PAGE_SIZE));
    const current = Math.min(Math.max(page, 0), pages - 1);
    const slice = channels.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
    const keyboard: InlineKeyboardButton[][] = slice.map((channel) => [
      {
        text: `${statusIcon(channel)} ${channel.title}`,
        callback_data: cb(channel.number, "card"),
      },
    ]);
    if (pages > 1) {
      const paging: InlineKeyboardButton[] = [];
      if (current > 0) paging.push({ text: "‹", callback_data: cb(0, `list.${current - 1}`) });
      if (current < pages - 1) {
        paging.push({ text: "›", callback_data: cb(0, `list.${current + 1}`) });
      }
      keyboard.push(paging);
    }
    if (await deps.canManageChannels(ctx)) {
      keyboard.push([
        { text: ctx.t("channels-btn-add-channel"), callback_data: cb(0, "addc") },
        { text: ctx.t("channels-btn-add-group"), callback_data: cb(0, "addg") },
      ]);
    }
    const text =
      channels.length === 0 ? ctx.t("channels-list-empty") : ctx.t("channels-list-title");
    await showMenu(ctx, text, { inline_keyboard: keyboard });
  }

  async function renderCard(
    ctx: BotContext,
    tenant: TenantContext,
    channelId: string,
  ): Promise<void> {
    const card = await service.getCard(tenant, channelId);
    if (!card) {
      await showMenu(ctx, ctx.t("channels-error-not-found"), { inline_keyboard: [] });
      return;
    }
    const { channel, allowed } = card;
    const now = new Date();
    const rightLine = (action: ChannelAction, missingIcon: string): string => {
      const label = ctx.t(`channels-action-${action}`);
      return allowed.has(action)
        ? `✅ ${label}`
        : `${missingIcon} ${ctx.t("channels-card-right-missing", { action: label })}`;
    };
    const text = [
      ctx.t("channels-card", {
        icon: KIND_ICONS[channel.kind],
        title: escapeHtml(channel.title),
        kind: ctx.t(`channels-kind-${channel.kind}`),
        username: channel.username ? `@${channel.username}` : ctx.t("channels-private"),
        timezone: `${channel.timezone} (${formatUtcOffset(channel.timezone, now)})`,
        discussion: escapeHtml(card.discussionTitle ?? ctx.t("channels-no-discussion")),
        members: card.memberCount,
        checkedAt: formatDateTime(channel.rightsCheckedAt, ctx.locale, channel.timezone),
      }),
      "",
      ctx.t("channels-card-rights-core"),
      ...CORE_ACTIONS.map((action) => rightLine(action, "⚠️")),
      "",
      ctx.t("channels-card-rights-optional"),
      ...OPTIONAL_ACTIONS.map((action) => rightLine(action, "▫️")),
    ].join("\n");
    const n = channel.number;
    const sectionRows: InlineKeyboardButton[][] = [];
    for (const section of deps.cardSections?.list() ?? []) {
      if (section.visible && !(await section.visible(ctx, channel.id))) continue;
      sectionRows.push([{ text: ctx.t(section.labelKey), callback_data: section.callbackData(n) }]);
    }
    await showMenu(
      ctx,
      text,
      {
        inline_keyboard: [
          [
            { text: ctx.t("channels-btn-refresh"), callback_data: cb(n, "rf") },
            { text: ctx.t("channels-btn-timezone"), callback_data: cb(n, "tz") },
          ],
          [
            { text: ctx.t("channels-btn-team"), callback_data: encodeCallbackData("tm", n, "ch") },
            channel.isActive
              ? { text: ctx.t("channels-btn-disconnect"), callback_data: cb(n, "off") }
              : { text: ctx.t("channels-btn-reconnect"), callback_data: cb(n, "on") },
          ],
          ...sectionRows,
          [{ text: ctx.t("channels-btn-back"), callback_data: cb(0, "list.0") }],
        ],
      },
      { html: true },
    );
  }

  async function renderTimezones(ctx: BotContext, channel: ChannelView): Promise<void> {
    const n = channel.number;
    const buttons = COMMON_TIMEZONES.map((zone, index) => ({
      text: `${channel.timezone === zone ? "• " : ""}${zone.replace(/^.*\//, "")}`,
      callback_data: cb(n, `tz.${index}`),
    }));
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += 3) {
      rows.push(buttons.slice(index, index + 3));
    }
    rows.push([{ text: ctx.t("channels-btn-manual-tz"), callback_data: cb(n, "tzm") }]);
    rows.push([{ text: ctx.t("channels-btn-back"), callback_data: cb(n, "card") }]);
    await showMenu(ctx, ctx.t("channels-btn-timezone"), { inline_keyboard: rows });
  }

  async function alert(ctx: BotContext, error: DomainError): Promise<void> {
    await ctx.answerCallbackQuery({
      text: ctx.t(error.messageKey, error.params as never),
      show_alert: true,
    });
  }

  composer.chatType("private").command("channels", async (ctx) => {
    if (!ctx.tenant) return;
    await renderList(ctx, ctx.tenant, 0);
  });

  composer.callbackQuery(CHANNEL_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";

    const list = /^list\.(\d+)$/.exec(arg);
    if (number === 0) {
      if (list?.[1] !== undefined) {
        await ctx.answerCallbackQuery();
        await renderList(ctx, tenant, Number(list[1]));
        return;
      }
      if (arg === "addc" || arg === "addg") {
        await ctx.answerCallbackQuery();
        await sendAddChatPrompt(ctx, deps, arg === "addc" ? "channel" : "group");
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    const channel = await service.getChannelByNumber(tenant, number);
    const access = channel ? await team.getEffectiveRole(tenant, channel.id) : null;
    if (!channel || !access) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found") });
      return;
    }

    switch (arg) {
      case "card":
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, channel.id);
        return;
      case "rf": {
        const result = await service.requireRights(tenant, channel.id, [], { live: true });
        await ctx.answerCallbackQuery(
          result.ok ? {} : { text: ctx.t(result.error.messageKey, result.error.params as never) },
        );
        await renderCard(ctx, tenant, channel.id);
        return;
      }
      case "tz":
        await ctx.answerCallbackQuery();
        await renderTimezones(ctx, channel);
        return;
      case "tzm": {
        const allowed = await team.requirePermission(tenant, channel.id, "manage_channel");
        if (!allowed.ok) return alert(ctx, allowed.error);
        await ctx.answerCallbackQuery();
        const arg: TimezoneConversationArg = {
          channelId: channel.id,
          locale: ctx.locale,
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          actorTelegramId: tenant.actorTelegramId,
          role: tenant.role,
        };
        await ctx.conversation.enter(TIMEZONE_CONVERSATION, arg);
        return;
      }
      case "off":
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t("channels-confirm-disconnect", { title: channel.title }), {
          inline_keyboard: [
            [
              { text: ctx.t("common-btn-confirm"), callback_data: cb(number, "offok") },
              { text: ctx.t("common-btn-cancel"), callback_data: cb(number, "card") },
            ],
          ],
        });
        return;
      case "offok": {
        const result = await service.disconnect(tenant, channel.id);
        if (!result.ok) return alert(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, channel.id);
        return;
      }
      case "on": {
        // A chat added by a stranger waits for a tenant admin; otherwise this is "reconnect".
        if (channel.deactivatedReason === "pending_approval") {
          if (!isTenantAdmin(ctx)) {
            await ctx.answerCallbackQuery({
              text: ctx.t("common-error-forbidden"),
              show_alert: true,
            });
            return;
          }
          const result = await service.activateChannel(tenant, channel.id);
          if (!result.ok) return alert(ctx, result.error);
          await ctx.answerCallbackQuery();
          await showMenu(ctx, ctx.t("channels-activated", { title: channel.title }), {
            inline_keyboard: [
              [{ text: ctx.t("channels-btn-open-card"), callback_data: cb(number, "card") }],
            ],
          });
          return;
        }
        const result = await service.reconnect(tenant, channel.id);
        if (!result.ok) return alert(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, channel.id);
        return;
      }
    }

    const zone = /^tz\.(\d+)$/.exec(arg);
    const timezone = zone?.[1] !== undefined ? COMMON_TIMEZONES[Number(zone[1])] : undefined;
    if (timezone) {
      const result = await service.setTimezone(tenant, channel.id, timezone);
      if (!result.ok) return alert(ctx, result.error);
      await ctx.answerCallbackQuery({ text: ctx.t("channels-timezone-saved") });
      await renderCard(ctx, tenant, channel.id);
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
