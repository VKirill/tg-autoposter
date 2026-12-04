import type { InlineKeyboardButton } from "grammy/types";

import { backRow, type BotConversationContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import { CORE_ACTIONS, OPTIONAL_ACTIONS, type ChannelAction } from "../models/channel-rights.js";
import { formatUtcOffset } from "../models/timezones.js";
import type { ChannelService } from "../services/channel-service.js";
import type { ChannelView } from "../types.js";
import type { ChannelCardSections } from "./card-sections.js";
import { escapeHtml, formatDateTime, showMenu } from "./display.js";

function cb(channelNumber: number, arg: string): string {
  return encodeCallbackData("ch", channelNumber, arg);
}

const KIND_ICONS: Readonly<Record<ChannelView["kind"], string>> = {
  channel: "📢",
  group: "👥",
  supergroup: "👥",
  forum: "🗂",
};

export interface ChannelCardDeps {
  readonly service: Pick<ChannelService, "getCard">;
  readonly cardSections?: Pick<ChannelCardSections, "list">;
}

/** Stale channel buttons lead back to the list instead of a dead end. */
export async function renderChannelNotFound(ctx: BotConversationContext): Promise<void> {
  await showMenu(ctx, ctx.t("channels-error-not-found"), {
    inline_keyboard: [backRow(ctx.t, cb(0, "list.0"))],
  });
}

/** The channel card with rights, sections, team, time zone and connection actions. */
export async function renderChannelCard(
  ctx: BotConversationContext,
  deps: ChannelCardDeps,
  tenant: TenantContext,
  channelId: string,
): Promise<void> {
  const card = await deps.service.getCard(tenant, channelId);
  if (!card) {
    await renderChannelNotFound(ctx);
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
          { text: ctx.t("channels-btn-team"), callback_data: encodeCallbackData("tm", n, "ch.c") },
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
