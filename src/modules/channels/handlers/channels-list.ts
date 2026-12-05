import type { InlineKeyboardButton } from "grammy/types";

import { mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import { allowedActions } from "../models/channel-rights.js";
import type { TeamService } from "../services/team-service.js";
import type { ChannelView } from "../types.js";
import { showMenu } from "./display.js";

const PAGE_SIZE = 8;

function cb(channelNumber: number, arg: string): string {
  return encodeCallbackData("ch", channelNumber, arg);
}

function statusIcon(channel: ChannelView): string {
  if (!channel.isActive) return channel.deactivatedReason === "pending_approval" ? "⏳" : "⛔";
  return allowedActions(channel.kind, channel.rights).has("publish") ? "✅" : "⚠️";
}

export interface ChannelsListDeps {
  readonly team: Pick<TeamService, "listVisibleChannels">;
  canManageChannels(ctx: BotContext): Promise<boolean>;
}

/** The paged channel list behind `/channels` and `ch|0|list.<page>`. */
export async function renderChannelsList(
  ctx: BotContext,
  deps: ChannelsListDeps,
  tenant: TenantContext,
  page: number,
): Promise<void> {
  const channels = await deps.team.listVisibleChannels(tenant);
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
  keyboard.push(mainMenuRow(ctx.t));
  const text = channels.length === 0 ? ctx.t("channels-list-empty") : ctx.t("channels-list-title");
  await showMenu(ctx, text, { inline_keyboard: keyboard });
}
