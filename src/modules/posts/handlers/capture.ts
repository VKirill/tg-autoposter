import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { tenantLogContext } from "../../../shared/index.js";
import { buildFromMessage, type IncomingMessageLike } from "../models/post-content.js";
import type { PostHandlerDeps } from "./composer.js";

const POSTABLE_KEYS = [
  "text",
  "caption",
  "photo",
  "video",
  "animation",
  "document",
  "audio",
  "voice",
  "sticker",
  "poll",
  "location",
  "contact",
  "video_note",
  "dice",
  "venue",
  "game",
  "story",
  "paid_media",
] as const satisfies readonly (keyof IncomingMessageLike)[];

/** Service messages (bot created, users shared, ...) are not content. */
function isContentMessage(message: IncomingMessageLike): boolean {
  return POSTABLE_KEYS.some((key) => message[key] !== undefined);
}

/**
 * Catch-all of the bot pipeline: any private message from someone allowed to
 * create posts becomes a draft (or a note, or new content for an edited post).
 */
export function registerCapture(composer: Composer<BotContext>, deps: PostHandlerDeps): void {
  composer.chatType("private").on("message", async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const message = ctx.message as unknown as IncomingMessageLike;
    const first = ctx.message.entities?.[0];
    if (first?.type === "bot_command" && first.offset === 0) return next();
    if (!isContentMessage(message)) return next();

    if (!(await deps.channels.hasAnyPermission(tenant, "create"))) {
      ctx.log.info(tenantLogContext(tenant), "capture refused: no create permission");
      await ctx.reply(ctx.t("posts-no-permission"));
      return;
    }

    if (message.media_group_id) {
      await deps.albums.add(tenant, ctx.chat.id, message);
      return;
    }

    const built = buildFromMessage(message);
    if (!built.ok) {
      await ctx.reply(ctx.t("posts-unsupported"));
      return;
    }
    await deps.flow.ingest({
      tenant,
      handle: { api: ctx.api, telegramBotId: ctx.me.id, username: ctx.me.username ?? "" },
      chatId: ctx.chat.id,
      locale: ctx.locale,
      content: built.value,
    });
  });
}
