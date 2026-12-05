import { Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";
import type { Redis } from "ioredis";

import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  type BotContext,
} from "../../../infrastructure/telegram/index.js";
import type { TenantsModule } from "../../tenants/index.js";
import { formatAdminCallback, hexToUuid, parseAdminCallback } from "../models/admin-callback.js";
import type { AnnouncementService } from "../services/announcement-service.js";
import { denyAdmin, isPrimaryInstanceAdmin } from "./admin-menu.js";

export interface AnnouncementComposerDeps {
  readonly tenants: TenantsModule;
  readonly announcements: AnnouncementService;
  readonly redis: Redis;
  readonly logger: Logger;
}

const AWAIT_TTL_SECONDS = 600;
const EMPTY_HEX = "0".repeat(32);

export function announcementAwaitKey(botId: string, userId: number): string {
  return `admin:await-ann:${botId}:${userId}`;
}

function promptKeyboard(ctx: BotContext): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: ctx.t("admin-button-cancel"),
          callback_data: formatAdminCallback("anncancel", EMPTY_HEX),
        },
      ],
    ],
  };
}

function previewKeyboard(ctx: BotContext, announcementHex: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: ctx.t("admin-button-ann-send"),
          callback_data: formatAdminCallback("annsend", announcementHex),
        },
        {
          text: ctx.t("admin-button-cancel"),
          callback_data: formatAdminCallback("anncancel", announcementHex),
        },
      ],
    ],
  };
}

function homeBackKeyboard(ctx: BotContext): InlineKeyboardMarkup {
  return {
    inline_keyboard: [backRow(ctx.t, formatAdminCallback("home", 0), "admin-button-back")],
  };
}

function progressKeyboard(ctx: BotContext, announcementHex: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: ctx.t("admin-button-cancel"),
          callback_data: formatAdminCallback("anncancel", announcementHex),
        },
      ],
    ],
  };
}

/** Collects one admin message, previews it and controls the owner announcement job. */
export function createAnnouncementComposer(deps: AnnouncementComposerDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  const log = deps.logger.child({ component: "admin-announcements" });

  composer.chatType("private").on("callback_query", async (ctx, next) => {
    if (ctx.botRecord.kind !== "primary" || !ctx.from) return next();
    if ((await deps.redis.get(announcementAwaitKey(ctx.botRecord.id, ctx.from.id))) !== "1")
      return next();
    const parsed = ctx.callbackQuery.data ? parseAdminCallback(ctx.callbackQuery.data) : null;
    if (parsed?.action.startsWith("ann")) return next();
    await answerStaleCallback(ctx);
  });

  composer.chatType("private").on("message", async (ctx, next) => {
    if (ctx.botRecord.kind !== "primary" || !ctx.from) return next();
    if (ctx.message.text?.startsWith("/")) return next();
    const key = announcementAwaitKey(ctx.botRecord.id, ctx.from.id);
    if ((await deps.redis.get(key)) !== "1") return next();
    if (!(await isPrimaryInstanceAdmin(ctx, deps.tenants))) {
      await deps.redis.del(key);
      return denyAdmin(ctx);
    }
    if (ctx.message.media_group_id) {
      await ctx.reply(ctx.t("admin-ann-album-unsupported"), { reply_markup: promptKeyboard(ctx) });
      return;
    }

    await deps.redis.del(key);
    const announcement = await deps.announcements.create(
      ctx.from.id,
      ctx.chat.id,
      ctx.message.message_id,
    );
    await ctx.api.copyMessage(ctx.chat.id, ctx.chat.id, ctx.message.message_id);
    const total = await deps.tenants.instanceQueries.countOwners();
    const hex = announcement.id.replaceAll("-", "");
    await ctx.reply(ctx.t("admin-ann-preview", { total }), {
      reply_markup: previewKeyboard(ctx, hex),
    });
  });

  composer.callbackQuery(/^adm\|ann/, async (ctx, next) => {
    const parsed = parseAdminCallback(ctx.callbackQuery.data);
    if (!parsed) return next();
    if (ctx.botRecord.kind !== "primary") return next();
    if (!(await isPrimaryInstanceAdmin(ctx, deps.tenants))) return denyAdmin(ctx);
    await ctx.answerCallbackQuery();

    if (parsed.action === "annnew") {
      await deps.redis.set(
        announcementAwaitKey(ctx.botRecord.id, ctx.from.id),
        "1",
        "EX",
        AWAIT_TTL_SECONDS,
      );
      await ctx.editMessageText(ctx.t("admin-ann-prompt"), { reply_markup: promptKeyboard(ctx) });
      return;
    }

    if (parsed.action === "annsend") {
      const announcementId = hexToUuid(parsed.arg);
      const announcement = await deps.announcements.get(announcementId);
      if (!announcement || announcement.status !== "draft") {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      const total = await deps.tenants.instanceQueries.countOwners();
      if (total === 0) {
        await deps.announcements.cancel(announcementId);
        await ctx.editMessageText(ctx.t("admin-ann-no-recipients"), {
          reply_markup: homeBackKeyboard(ctx),
        });
        return;
      }
      const hex = parsed.arg;
      const progress = await ctx.reply(
        ctx.t("admin-ann-progress", {
          done: 0,
          total,
          sent: 0,
          blocked: 0,
          failed: 0,
        }),
        {
          reply_markup: progressKeyboard(ctx, hex),
        },
      );
      await deps.announcements.setProgressMessage(
        announcementId,
        progress.chat.id,
        progress.message_id,
      );
      await deps.announcements.start(announcementId);
      try {
        await ctx.editMessageText(
          ctx.t("admin-ann-progress", {
            done: 0,
            total,
            sent: 0,
            blocked: 0,
            failed: 0,
          }),
          { reply_markup: homeBackKeyboard(ctx) },
        );
      } catch (error) {
        log.debug({ err: error, announcementId }, "announcement preview not edited");
      }
      return;
    }

    if (parsed.action === "anncancel") {
      if (parsed.arg === EMPTY_HEX) {
        await deps.redis.del(announcementAwaitKey(ctx.botRecord.id, ctx.from.id));
        await ctx.editMessageText(ctx.t("common-cancelled"), {
          reply_markup: homeBackKeyboard(ctx),
        });
        log.debug({ screen: "announcement", origin: "prompt" }, "admin dialog cancelled");
        return;
      }
      const announcementId = hexToUuid(parsed.arg);
      const cancelled = await deps.announcements.cancel(announcementId);
      const announcement = await deps.announcements.get(announcementId);
      if (!cancelled || !announcement) {
        await ctx.editMessageText(ctx.t("common-error-expired"), {
          reply_markup: homeBackKeyboard(ctx),
        });
        return;
      }
      await ctx.editMessageText(
        ctx.t("admin-ann-cancelled", {
          sent: announcement.sent,
          total: announcement.total,
        }),
        { reply_markup: homeBackKeyboard(ctx) },
      );
      log.debug(
        { screen: "announcement", origin: announcement.status === "draft" ? "preview" : "sending" },
        "admin dialog cancelled",
      );
    }
  });

  return composer;
}
