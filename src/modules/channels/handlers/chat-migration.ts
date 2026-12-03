import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { ChannelHandlerDeps } from "./composer.js";

/** A group became a supergroup: Telegram sends `migrate_to_chat_id` in the old chat. */
export function registerChatMigration(
  composer: Composer<BotContext>,
  deps: ChannelHandlerDeps,
): void {
  composer.on("message:migrate_to_chat_id", async (ctx) => {
    if (ctx.chat.type !== "group") return;
    await deps.service.migrateChat(ctx.botRecord.id, ctx.chat.id, ctx.message.migrate_to_chat_id);
  });
}
