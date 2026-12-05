import { Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { Logger } from "../../../infrastructure/logger/index.js";
import { mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import { DomainError } from "../../../shared/index.js";
import type { AdminBotRow, TenantsModule } from "../../tenants/index.js";
import {
  formatAdminCallback,
  hexToUuid,
  parseAdminCallback,
  uuidToHex,
} from "../models/admin-callback.js";
import type { AdminBotsService } from "../services/admin-bots-service.js";
import { ADMIN_BOTS_PAGE_SIZE } from "../services/admin-bots-service.js";
import type { AdminStatsService } from "../services/admin-stats-service.js";

export interface AdminMenuComposerDeps {
  readonly tenants: TenantsModule;
  readonly stats: AdminStatsService;
  readonly bots: AdminBotsService;
  readonly logger: Logger;
  readonly clock?: Clock;
}

const STATUS_ICONS: Record<AdminBotRow["status"], string> = {
  active: "✅",
  disabled: "⛔",
  revoked: "🔑",
  error: "⚠️",
};

export async function isPrimaryInstanceAdmin(
  ctx: BotContext,
  tenants: TenantsModule,
): Promise<boolean> {
  return (
    ctx.botRecord.kind === "primary" &&
    ctx.from !== undefined &&
    (await tenants.instance.isInstanceAdmin(ctx.from.id))
  );
}

export async function denyAdmin(ctx: BotContext): Promise<void> {
  ctx.log.warn({ botId: ctx.botRecord.id, telegramUserId: ctx.from?.id }, "admin command denied");
  const text = ctx.t("admin-not-allowed");
  if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text, show_alert: true });
  else await ctx.reply(text);
}

function backKeyboard(ctx: BotContext): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: ctx.t("admin-button-back"), callback_data: formatAdminCallback("home", 0) }],
    ],
  };
}

function homeKeyboard(ctx: BotContext): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: ctx.t("admin-button-stats"), callback_data: formatAdminCallback("stats", 0) },
        { text: ctx.t("admin-button-bots"), callback_data: formatAdminCallback("bots", 0) },
      ],
      [
        {
          text: ctx.t("admin-button-announce"),
          callback_data: formatAdminCallback("annnew", 0),
        },
      ],
      mainMenuRow(ctx.t),
    ],
  };
}

function pagesOf(total: number): number {
  return Math.max(1, Math.ceil(total / ADMIN_BOTS_PAGE_SIZE));
}

async function editOrReply(
  ctx: BotContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
): Promise<void> {
  if (ctx.callbackQuery?.message) {
    await ctx.editMessageText(text, { reply_markup });
    return;
  }
  await ctx.reply(text, { reply_markup });
}

/** `/admin`, instance statistics, paged bot cards and disable/enable confirmations. */
export function createAdminMenuComposer(deps: AdminMenuComposerDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "admin-menu" });

  async function renderHome(ctx: BotContext): Promise<void> {
    await editOrReply(ctx, ctx.t("admin-home-title"), homeKeyboard(ctx));
  }

  async function renderStats(ctx: BotContext): Promise<void> {
    const stats = await deps.stats.getInstanceStats(clock.now());
    const queueLines = Object.entries(stats.queues)
      .map(
        ([name, counts]) =>
          `${name}: ${counts.wait} / ${counts.active} / ${counts.delayed} / ${counts.failed}`,
      )
      .join("\n");
    await editOrReply(
      ctx,
      ctx.t("admin-stats", {
        tenantsActive: stats.tenants.active,
        tenantsDisabled: stats.tenants.disabled,
        botsActive: stats.bots.active,
        botsError: stats.bots.error,
        botsRevoked: stats.bots.revoked,
        botsDisabled: stats.bots.disabled,
        channelsActive: stats.channelsActive,
        postsScheduled: stats.postsScheduled,
        postsPublishedToday: stats.postsPublishedToday,
        failedJobs: stats.failedJobs24hCapped ? `≥${stats.failedJobs24h}` : stats.failedJobs24h,
        queueLines,
      }),
      backKeyboard(ctx),
    );
  }

  async function renderBots(ctx: BotContext, page: number): Promise<void> {
    const { items, total } = await deps.bots.listBots(page);
    const pages = pagesOf(total);
    const rows = items.map((bot) => [
      {
        text: `${STATUS_ICONS[bot.status]} @${bot.username}`,
        callback_data: formatAdminCallback("bot", uuidToHex(bot.id)),
      },
    ]);
    const navigation = [];
    if (page > 0) {
      navigation.push({
        text: ctx.t("admin-button-prev"),
        callback_data: formatAdminCallback("bots", page - 1),
      });
    }
    if (page + 1 < pages) {
      navigation.push({
        text: ctx.t("admin-button-next"),
        callback_data: formatAdminCallback("bots", page + 1),
      });
    }
    if (navigation.length > 0) rows.push(navigation);
    rows.push([
      { text: ctx.t("admin-button-back"), callback_data: formatAdminCallback("home", 0) },
    ]);
    await editOrReply(ctx, ctx.t("admin-bots-title", { total, page: page + 1, pages }), {
      inline_keyboard: rows,
    });
  }

  function cardKeyboard(ctx: BotContext, bot: AdminBotRow): InlineKeyboardMarkup {
    const botHex = uuidToHex(bot.id);
    const tenantHex = uuidToHex(bot.tenantId);
    const rows = [];
    if (bot.status === "active" || bot.status === "error") {
      rows.push([
        {
          text: ctx.t("admin-button-disable-bot"),
          callback_data: formatAdminCallback("botoff", botHex),
        },
      ]);
    }
    if (bot.status === "disabled") {
      rows.push([
        {
          text: ctx.t("admin-button-enable-bot"),
          callback_data: formatAdminCallback("boton", botHex),
        },
      ]);
    }
    rows.push([
      bot.tenantStatus === "active"
        ? {
            text: ctx.t("admin-button-disable-tenant"),
            callback_data: formatAdminCallback("tenoff", tenantHex),
          }
        : {
            text: ctx.t("admin-button-enable-tenant"),
            callback_data: formatAdminCallback("tenon", tenantHex),
          },
    ]);
    rows.push([
      {
        text: ctx.t("admin-button-back"),
        callback_data: formatAdminCallback("bots", 0),
      },
    ]);
    return { inline_keyboard: rows };
  }

  async function renderBotCard(ctx: BotContext, botId: string): Promise<void> {
    const bot = await deps.bots.getBot(botId);
    if (!bot) {
      await editOrReply(ctx, ctx.t("common-error-not-found"), backKeyboard(ctx));
      return;
    }
    await editOrReply(
      ctx,
      ctx.t("admin-bot-card", {
        username: bot.username,
        kind: ctx.t(`admin-bot-kind-${bot.kind}`),
        status: ctx.t(`admin-status-${bot.status}`),
        tenantStatus: bot.tenantStatus,
        ownerId: bot.ownerTelegramUserId,
        lastError: bot.lastError ?? "—",
        createdAt: bot.createdAt,
      }),
      cardKeyboard(ctx, bot),
    );
  }

  async function confirmDisableBot(ctx: BotContext, botId: string): Promise<void> {
    const bot = await deps.bots.getBot(botId);
    if (!bot) return renderBotCard(ctx, botId);
    await editOrReply(ctx, ctx.t("admin-confirm-disable-bot", { username: bot.username }), {
      inline_keyboard: [
        [
          {
            text: ctx.t("admin-button-confirm"),
            callback_data: formatAdminCallback("botoff!", uuidToHex(botId)),
          },
          {
            text: ctx.t("admin-button-cancel"),
            callback_data: formatAdminCallback("bot", uuidToHex(botId)),
          },
        ],
      ],
    });
  }

  async function confirmDisableTenant(ctx: BotContext, tenantId: string): Promise<void> {
    const bots = await deps.tenants.bots.listTenantBots(tenantId);
    await editOrReply(ctx, ctx.t("admin-confirm-disable-tenant", { bots: bots.length }), {
      inline_keyboard: [
        [
          {
            text: ctx.t("admin-button-confirm"),
            callback_data: formatAdminCallback("tenoff!", uuidToHex(tenantId)),
          },
          {
            text: ctx.t("admin-button-cancel"),
            callback_data: formatAdminCallback("bots", 0),
          },
        ],
      ],
    });
  }

  async function actionFailure(ctx: BotContext, error: unknown): Promise<void> {
    if (error instanceof DomainError) {
      if (error.code === "primary_bot_forbidden" && ctx.callbackQuery?.data) {
        const parsed = parseAdminCallback(ctx.callbackQuery.data);
        if (parsed) {
          const target = parsed.action.startsWith("bot")
            ? { botId: hexToUuid(parsed.arg) }
            : { tenantId: hexToUuid(parsed.arg) };
          log.info(
            { action: parsed.action, ...target, adminId: ctx.from?.id ?? 0 },
            "admin action refused",
          );
        }
      }
      await editOrReply(ctx, ctx.t(error.messageKey, error.params as never), backKeyboard(ctx));
      return;
    }
    log.error({ err: error }, "admin action failed");
    await editOrReply(ctx, ctx.t("admin-action-failed"), backKeyboard(ctx));
  }

  async function finishAction(
    ctx: BotContext,
    key: string,
    params: Record<string, string | number>,
  ) {
    await editOrReply(ctx, ctx.t(key, params), backKeyboard(ctx));
  }

  composer.command("admin", async (ctx, next) => {
    if (ctx.botRecord.kind !== "primary") return next();
    if (!(await isPrimaryInstanceAdmin(ctx, deps.tenants))) return denyAdmin(ctx);
    await renderHome(ctx);
  });

  composer.callbackQuery(/^adm\|/, async (ctx, next) => {
    const parsed = parseAdminCallback(ctx.callbackQuery.data);
    if (!parsed) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    if (parsed.action.startsWith("ann")) return next();
    if (ctx.botRecord.kind !== "primary") return next();
    if (!(await isPrimaryInstanceAdmin(ctx, deps.tenants))) return denyAdmin(ctx);
    await ctx.answerCallbackQuery();

    try {
      switch (parsed.action) {
        case "home":
          log.debug({ screen: "home", origin: "back" }, "admin back");
          await renderHome(ctx);
          return;
        case "stats":
          await renderStats(ctx);
          return;
        case "bots":
          await renderBots(ctx, Number(parsed.arg));
          return;
        case "bot":
          await renderBotCard(ctx, hexToUuid(parsed.arg));
          return;
        case "botoff":
          await confirmDisableBot(ctx, hexToUuid(parsed.arg));
          return;
        case "botoff!": {
          const botId = hexToUuid(parsed.arg);
          const bot = await deps.bots.disableBot(botId, ctx.from.id);
          await finishAction(ctx, "admin-bot-disabled", { username: bot.username });
          return;
        }
        case "boton": {
          const botId = hexToUuid(parsed.arg);
          const bot = await deps.bots.enableBot(botId, ctx.from.id);
          await finishAction(ctx, "admin-bot-enabled", { username: bot.username });
          return;
        }
        case "tenoff":
          await confirmDisableTenant(ctx, hexToUuid(parsed.arg));
          return;
        case "tenoff!": {
          const tenantId = hexToUuid(parsed.arg);
          const result = await deps.bots.disableTenant(tenantId, ctx.from.id);
          await finishAction(ctx, "admin-tenant-disabled", { bots: result.bots });
          return;
        }
        case "tenon": {
          const tenantId = hexToUuid(parsed.arg);
          await deps.bots.enableTenant(tenantId, ctx.from.id);
          await finishAction(ctx, "admin-tenant-enabled", {});
          return;
        }
        default:
          return next();
      }
    } catch (error) {
      await actionFailure(ctx, error);
    }
  });

  return composer;
}
