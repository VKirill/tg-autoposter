import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { SubscriberService } from "../services/subscriber-service.js";

const OUT_STATUSES = new Set(["left", "kicked"]);

function isMembership(status: string, isMember: boolean | undefined): boolean {
  if (status === "member" || status === "administrator" || status === "creator") return true;
  return status === "restricted" && isMember === true;
}

export interface ChatMemberHandlerDeps {
  readonly subscribers: SubscriberService;
  readonly channels: Pick<ChannelsApi, "getChannelByChat">;
}

/** Channel membership changes keep the subscriber table in sync. */
export function registerChatMemberHandler(
  composer: Composer<BotContext>,
  deps: ChatMemberHandlerDeps,
): void {
  composer.on("chat_member", async (ctx) => {
    const update = ctx.chatMember;
    if (update.new_chat_member.user.is_bot) {
      ctx.log.debug({ reason: "bot user" }, "chat_member ignored");
      return;
    }
    const channel = await deps.channels.getChannelByChat(ctx.botRecord.id, update.chat.id);
    if (!channel) {
      ctx.log.debug({ reason: "channel not connected" }, "chat_member ignored");
      return;
    }
    const oldStatus = update.old_chat_member.status;
    const newMember = update.new_chat_member;
    const now = new Date();

    if (
      OUT_STATUSES.has(oldStatus) &&
      isMembership(newMember.status, "is_member" in newMember ? newMember.is_member : undefined)
    ) {
      await deps.subscribers.recordMemberJoined({
        tenantId: channel.tenantId,
        channelId: channel.id,
        telegramUserId: newMember.user.id,
        joinedAt: now,
        source: "chat_member",
        inviteLinkName: update.invite_link?.name ?? null,
        languageCode: newMember.user.language_code ?? null,
      });
      return;
    }
    if (OUT_STATUSES.has(newMember.status)) {
      await deps.subscribers.recordMemberLeft({
        tenantId: channel.tenantId,
        channelId: channel.id,
        telegramUserId: newMember.user.id,
        leftAt: now,
      });
      return;
    }
    ctx.log.debug({ reason: "status unchanged" }, "chat_member ignored");
  });
}

/** Private chats: a block clears reachability, an unblock restores it. Runs after Task 15's handler. */
export function registerPrivateMyChatMember(
  composer: Composer<BotContext>,
  deps: Pick<ChatMemberHandlerDeps, "subscribers">,
): void {
  composer.on("my_chat_member", async (ctx, next) => {
    const update = ctx.myChatMember;
    if (update.chat.type !== "private") return next();
    const status = update.new_chat_member.status;
    if (status === "kicked") {
      await deps.subscribers.markBlockedByUser(
        ctx.botRecord.tenantId,
        ctx.botRecord.id,
        update.from.id,
        true,
      );
    } else if (status === "member") {
      await deps.subscribers.markBlockedByUser(
        ctx.botRecord.tenantId,
        ctx.botRecord.id,
        update.from.id,
        false,
      );
    }
    return next();
  });
}
