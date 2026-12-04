import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import {
  backRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { SlotRow } from "../schema.js";
import type { PostHandlerDeps } from "./composer.js";
import { SLOT_ADD_CONVERSATION, type SlotAddConversationArg } from "./conversations.js";
import { formatMinute, hexToUuid, uuidToHex, weekdayName } from "./format.js";
import { alertError, showMenu } from "./post-menu.js";

export const SLOTS_CALLBACK = /^sl\|(\d+)\|(.+)$/;
/** Telegram allows 100 buttons per keyboard; keep room for add and back. */
const MAX_REMOVE_BUTTONS = 90;
const REMOVE_PER_ROW = 3;

const slotCb = (channelNo: number, arg: string) => encodeCallbackData("sl", channelNo, arg);

type SlotsViewDeps = Pick<PostHandlerDeps, "slots" | "channels">;

function describeSlots(ctx: BotConversationContext, slots: readonly SlotRow[]): string[] {
  const lines: string[] = [];
  for (const profile of ["regular", "ad"] as const) {
    const ofProfile = slots.filter((slot) => slot.profile === profile);
    if (ofProfile.length === 0) continue;
    if (profile === "ad") lines.push("", ctx.t("posts-slot-profile-ad"));
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const times = ofProfile.filter((slot) => slot.weekday === weekday);
      if (times.length === 0) continue;
      lines.push(
        `${weekdayName(weekday, ctx.locale)}: ${times.map((s) => formatMinute(s.minuteOfDay)).join(", ")}`,
      );
    }
  }
  return lines;
}

async function navigationRow(
  ctx: BotConversationContext,
  deps: SlotsViewDeps,
  tenant: TenantContext,
): Promise<InlineKeyboardButton[]> {
  const managed = await deps.channels.listChannelsWithPermission(tenant, "manage_channel");
  return managed.length > 1 ? backRow(ctx.t, slotCb(0, "list")) : mainMenuRow(ctx.t);
}

/** The weekly slot grid of one channel, with Back only when a chooser exists. */
export async function renderSlotsChannel(
  ctx: BotConversationContext,
  deps: SlotsViewDeps,
  tenant: TenantContext,
  channelNo: number,
): Promise<void> {
  const result = await deps.slots.listSlots(tenant, channelNo);
  if (!result.ok) {
    if (ctx.callbackQuery) await alertError(ctx, result.error);
    else {
      await ctx.reply(ctx.t(result.error.messageKey), {
        reply_markup: { inline_keyboard: [mainMenuRow(ctx.t)] },
      });
    }
    return;
  }
  const { channel, slots: rows } = result.value;
  const text = [
    ctx.t("posts-slots-title", { channel: channel.title, timezone: channel.timezone }),
    ...(rows.length === 0 ? [ctx.t("posts-slots-empty")] : describeSlots(ctx, rows)),
  ].join("\n");
  const keyboard: InlineKeyboardButton[][] = [
    [{ text: `➕ ${ctx.t("posts-btn-add-slots")}`, callback_data: slotCb(channelNo, "add") }],
  ];
  const removable = rows.slice(0, MAX_REMOVE_BUTTONS).map((slot) => ({
    text: `🗑 ${weekdayName(slot.weekday, ctx.locale)} ${formatMinute(slot.minuteOfDay)}${slot.profile === "ad" ? " ₽" : ""}`,
    callback_data: slotCb(channelNo, `rm.${uuidToHex(slot.id)}`),
  }));
  for (let index = 0; index < removable.length; index += REMOVE_PER_ROW) {
    keyboard.push(removable.slice(index, index + REMOVE_PER_ROW));
  }
  keyboard.push(await navigationRow(ctx, deps, tenant));
  await showMenu(ctx, text, { inline_keyboard: keyboard });
}

/** `/slots`: the weekly publishing grid of each channel the user manages. */
export function registerSlotsMenu(composer: Composer<BotContext>, deps: PostHandlerDeps): void {
  const { slots, channels } = deps;

  async function renderList(ctx: BotContext, tenant: TenantContext): Promise<void> {
    const managed = await channels.listChannelsWithPermission(tenant, "manage_channel");
    const only = managed.length === 1 ? managed[0] : undefined;
    if (only) {
      await renderSlotsChannel(ctx, deps, tenant, only.number);
      return;
    }
    if (managed.length === 0) {
      await showMenu(ctx, ctx.t("channels-list-empty"), {
        inline_keyboard: [mainMenuRow(ctx.t)],
      });
      return;
    }
    await showMenu(ctx, ctx.t("posts-slots-menu-label"), {
      inline_keyboard: [
        ...managed.map((channel) => [
          { text: channel.title, callback_data: slotCb(channel.number, "show") },
        ]),
        mainMenuRow(ctx.t),
      ],
    });
  }

  composer.chatType("private").command("slots", async (ctx) => {
    if (!ctx.tenant) return;
    await renderList(ctx, ctx.tenant);
  });

  composer.callbackQuery(SLOTS_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const channelNo = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    if (arg === "list") {
      await ctx.answerCallbackQuery();
      ctx.log.debug({ screen: "slots", origin: "channel-chooser" }, "posts back");
      await renderList(ctx, tenant);
      return;
    }
    if (channelNo === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    if (arg === "show") {
      await ctx.answerCallbackQuery();
      await renderSlotsChannel(ctx, deps, tenant, channelNo);
      return;
    }
    if (arg === "add") {
      const allowed = await slots.listSlots(tenant, channelNo);
      if (!allowed.ok) {
        await alertError(ctx, allowed.error);
        return;
      }
      await ctx.answerCallbackQuery();
      const conversationArg: SlotAddConversationArg = {
        channelNo,
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(SLOT_ADD_CONVERSATION, conversationArg);
      return;
    }
    const remove = /^rm\.([0-9a-f]{32})$/.exec(arg);
    const slotId = remove?.[1] ? hexToUuid(remove[1]) : null;
    if (slotId) {
      const result = await slots.removeSlot(tenant, slotId);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      await renderSlotsChannel(ctx, deps, tenant, channelNo);
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
