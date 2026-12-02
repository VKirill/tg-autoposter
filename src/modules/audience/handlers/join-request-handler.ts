import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { JoinRequestService } from "../services/join-request-service.js";

/** `chat_join_request` → subscriber row, welcomes and approval; Telegram must always get 200. */
export function registerJoinRequestHandler(
  composer: Composer<BotContext>,
  service: JoinRequestService,
): void {
  composer.on("chat_join_request", async (ctx) => {
    const request = ctx.chatJoinRequest;
    try {
      await service.handleJoinRequest({
        botId: ctx.botRecord.id,
        telegramChatId: request.chat.id,
        fromUserId: request.from.id,
        userChatId: request.user_chat_id,
        languageCode: request.from.language_code ?? null,
        inviteLinkName: request.invite_link?.name ?? null,
        date: new Date(request.date * 1000),
      });
    } catch (error) {
      ctx.log.error({ err: error, channelChatId: request.chat.id }, "join request handling failed");
    }
  });
}
