import type { Composer } from "grammy";
import type { ChatAdministratorRights, KeyboardButtonRequestChat } from "grammy/types";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { renderChannelsList } from "./channels-list.js";
import type { ChannelHandlerDeps } from "./composer.js";
import { askApproval, claimConnectNotice } from "./connect-notices.js";

const NO_RIGHTS: ChatAdministratorRights = {
  is_anonymous: false,
  can_manage_chat: false,
  can_delete_messages: false,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_send_welcome_messages: false,
};

/** Rights Telegram pre-fills when the user adds the bot to a channel. */
export const RIGHTS_CHANNEL: ChatAdministratorRights = {
  ...NO_RIGHTS,
  can_post_messages: true,
  can_edit_messages: true,
  can_delete_messages: true,
  can_invite_users: true,
};

/** Rights Telegram pre-fills when the user adds the bot to a group or forum. */
export const RIGHTS_GROUP: ChatAdministratorRights = {
  ...NO_RIGHTS,
  can_delete_messages: true,
  can_invite_users: true,
  can_pin_messages: true,
};

/**
 * Rights the user must hold to add the bot with `bot` rights: the same rights
 * plus adding admins. Telegram rejects a picker that sets bot rights without
 * user rights (`USER_RIGHTS_MISSING`), and the user rights must be a superset.
 */
function userRightsFor(bot: ChatAdministratorRights): ChatAdministratorRights {
  return { ...bot, can_promote_members: true };
}

export const REQUEST_ID_CHANNEL = 1;
export const REQUEST_ID_GROUP = 2;

function requestChat(kind: "channel" | "group"): KeyboardButtonRequestChat {
  return kind === "channel"
    ? {
        request_id: REQUEST_ID_CHANNEL,
        chat_is_channel: true,
        bot_is_member: true,
        request_title: true,
        request_username: true,
        user_administrator_rights: userRightsFor(RIGHTS_CHANNEL),
        bot_administrator_rights: RIGHTS_CHANNEL,
      }
    : {
        request_id: REQUEST_ID_GROUP,
        chat_is_channel: false,
        bot_is_member: true,
        request_title: true,
        request_username: true,
        user_administrator_rights: userRightsFor(RIGHTS_GROUP),
        bot_administrator_rights: RIGHTS_GROUP,
      };
}

/** Sends the `request_chat` keyboard for a channel or a group. */
export async function sendAddChatPrompt(
  ctx: BotContext,
  deps: ChannelHandlerDeps,
  kind: "channel" | "group",
): Promise<void> {
  if (!(await deps.canManageChannels(ctx))) {
    await ctx.reply(ctx.t("common-error-forbidden"));
    return;
  }
  const label = kind === "channel" ? "channels-btn-pick-channel" : "channels-btn-pick-group";
  await ctx.reply(
    ctx.t(kind === "channel" ? "channels-add-channel-prompt" : "channels-add-group-prompt"),
    {
      reply_markup: {
        keyboard: [
          [{ text: ctx.t(label), request_chat: requestChat(kind) }],
          [{ text: ctx.t("common-btn-cancel") }],
        ],
        one_time_keyboard: true,
        resize_keyboard: true,
      },
    },
  );
  if (ctx.from) {
    await deps.pendingInput.set(ctx.botRecord.id, ctx.from.id, { kind: "add-channel", ref: kind });
  }
  ctx.log.debug({ kind }, "add chat prompt sent");
}

/** `/addchannel`, `/addgroup` and the `chat_shared` answer. */
export function registerAddChannel(composer: Composer<BotContext>, deps: ChannelHandlerDeps): void {
  const privateChats = composer.chatType("private");

  privateChats.command("addchannel", (ctx) => sendAddChatPrompt(ctx, deps, "channel"));
  privateChats.command("addgroup", (ctx) => sendAddChatPrompt(ctx, deps, "group"));

  privateChats.on("message:text", async (ctx, next) => {
    const pending = await deps.pendingInput.peek(ctx.botRecord.id, ctx.from.id);
    if (pending?.kind !== "add-channel" || ctx.message.text.trim() !== ctx.t("common-btn-cancel")) {
      return next();
    }
    await deps.pendingInput.clear(ctx.botRecord.id, ctx.from.id);
    ctx.log.debug({ screen: "add-channel", origin: "reply-keyboard" }, "channels dialog cancelled");
    await ctx.reply(ctx.t("common-cancelled"), {
      reply_markup: { remove_keyboard: true as const },
    });
    if (ctx.tenant) await renderChannelsList(ctx, deps, ctx.tenant, 0);
  });

  privateChats.on("message:chat_shared", async (ctx, next) => {
    const shared = ctx.message.chat_shared;
    if (shared.request_id !== REQUEST_ID_CHANNEL && shared.request_id !== REQUEST_ID_GROUP) {
      return next();
    }
    const close = { reply_markup: { remove_keyboard: true as const } };
    await deps.pendingInput.clear(ctx.botRecord.id, ctx.from.id);
    if (!(await deps.canManageChannels(ctx))) {
      await ctx.reply(ctx.t("common-error-forbidden"), close);
      return;
    }
    const botId = ctx.botRecord.id;
    const result = await deps.service.connectChat({
      tenantId: ctx.botRecord.tenantId,
      botId,
      chatId: shared.chat_id,
      addedBy: ctx.from.id,
      source: "chat_shared",
    });
    if (!result.ok) {
      await ctx.reply(ctx.t(result.error.messageKey, result.error.params as never), close);
      return;
    }
    const { channel, activated } = result.value;
    const claimed = await claimConnectNotice(deps.redis, botId, shared.chat_id);
    if (!claimed) {
      // `my_chat_member` already told the user; only close the keyboard.
      await ctx.reply(ctx.t("channels-keyboard-done"), close);
      return;
    }
    if (!activated) {
      await askApproval(deps, { botId, addedBy: ctx.from.id, result: result.value });
      await ctx.reply(ctx.t("channels-pending-for-adder", { title: channel.title }), close);
      return;
    }
    await ctx.reply(ctx.t("channels-connected", { title: channel.title }), close);
  });
}
