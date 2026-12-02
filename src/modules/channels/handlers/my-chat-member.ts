import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { ChannelHandlerDeps } from "./composer.js";
import { announceConnection, claimConnectNotice } from "./connect-notices.js";

const OUT_STATUSES = new Set(["left", "kicked"]);

/** The bot was added to, promoted in, or removed from a group or channel. */
export function registerMyChatMember(
  composer: Composer<BotContext>,
  deps: ChannelHandlerDeps,
): void {
  composer.on("my_chat_member", async (ctx, next) => {
    const update = ctx.myChatMember;
    // Private chats (users blocking the bot) belong to the audience module.
    if (update.chat.type === "private") return next();
    const botId = ctx.botRecord.id;
    const tenantId = ctx.botRecord.tenantId;
    const status = update.new_chat_member.status;

    if (OUT_STATUSES.has(status)) {
      const before = await deps.service.getChannelByChat(botId, update.chat.id);
      const view = await deps.service.markRemoved(botId, update.chat.id, "bot_removed");
      if (view && before?.isActive) {
        await deps.notifier.notifyTenantAdmins(tenantId, botId, "channels-removed", {
          title: view.title,
        });
      }
      return;
    }

    const result = await deps.service.connectChat({
      tenantId,
      botId,
      chatId: update.chat.id,
      addedBy: update.from.is_bot ? null : update.from.id,
      source: "my_chat_member",
    });
    if (!result.ok) {
      ctx.log.warn({ code: result.error.code, chatId: update.chat.id }, "channel connect rejected");
      return;
    }
    const wasOut = OUT_STATUSES.has(update.old_chat_member.status);
    // Rights changes of an already connected chat need no message.
    if (!result.value.inserted && !wasOut) return;
    if (!(await claimConnectNotice(deps.redis, botId, update.chat.id))) return;
    await announceConnection(deps, {
      botId,
      addedBy: update.from.is_bot ? null : update.from.id,
      result: result.value,
    });
  });
}
