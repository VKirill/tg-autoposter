import { Composer, type Api } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import {
  describeTelegramError,
  MAIN_MENU_CALLBACK,
  type BotContext,
  type BotRegistry,
  type PendingInputStore,
} from "../../../infrastructure/telegram/index.js";
import type { BotService, BotView } from "../services/bot-service.js";
import { ROTATE_TOKEN_INPUT } from "./language.js";

export interface BotSettingsDeps {
  readonly bots: BotService;
  readonly registry: BotRegistry;
  readonly pendingInput: PendingInputStore;
  readonly config: {
    readonly defaultTimezone: string;
    readonly updatesMode: "webhook" | "polling";
  };
}

const CALLBACKS = {
  card: "tn|bot",
  token: "tn|tok",
  rotate: "tn|rot",
  rotateYes: "tn|rot|y",
  cancel: "tn|cancel",
} as const;

function canManage(ctx: BotContext): boolean {
  return ctx.tenant?.role === "owner" || ctx.tenant?.role === "admin";
}

/** `/bot`, `/updatebot` and token rotation for the bot the user is talking to. */
export function createBotSettingsComposer(deps: BotSettingsDeps): Composer<BotContext> {
  const { bots, registry, pendingInput, config } = deps;
  const composer = new Composer<BotContext>();

  async function currentBot(ctx: BotContext): Promise<BotView | null> {
    if (!ctx.tenant || !canManage(ctx)) {
      await answer(ctx, ctx.t("common-error-forbidden"));
      return null;
    }
    const bot = await bots.getBot(ctx.tenant.tenantId, ctx.botRecord.id);
    if (!bot) await answer(ctx, ctx.t("tenants-error-bot-not-found"));
    return bot;
  }

  async function answer(ctx: BotContext, text: string, markup?: InlineKeyboardMarkup) {
    if (ctx.callbackQuery) await ctx.answerCallbackQuery();
    await ctx.reply(text, markup ? { reply_markup: markup } : {});
  }

  function cardKeyboard(ctx: BotContext, bot: BotView): InlineKeyboardMarkup {
    const rows: InlineKeyboardMarkup["inline_keyboard"] = [];
    if (bot.kind === "token") {
      rows.push([{ text: ctx.t("tenants-btn-update-token"), callback_data: CALLBACKS.token }]);
    } else if (bot.kind === "managed") {
      rows.push([{ text: ctx.t("tenants-btn-rotate-managed"), callback_data: CALLBACKS.rotate }]);
    }
    rows.push([{ text: ctx.t("common-btn-back"), callback_data: MAIN_MENU_CALLBACK }]);
    return { inline_keyboard: rows };
  }

  async function showCard(ctx: BotContext): Promise<void> {
    const bot = await currentBot(ctx);
    if (!bot) return;
    const tokenUpdatedAt = new Intl.DateTimeFormat(ctx.locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: config.defaultTimezone,
    }).format(bot.tokenUpdatedAt);
    await answer(
      ctx,
      ctx.t("tenants-bot-card", {
        username: bot.username,
        kind: bot.kind,
        status: bot.status,
        tokenUpdatedAt,
        mode: config.updatesMode,
        lastError: bot.lastError ?? "—",
      }),
      cardKeyboard(ctx, bot),
    );
  }

  function confirmRotateKeyboard(ctx: BotContext): InlineKeyboardMarkup {
    return {
      inline_keyboard: [
        [
          { text: ctx.t("common-btn-confirm"), callback_data: CALLBACKS.rotateYes },
          { text: ctx.t("common-btn-cancel"), callback_data: CALLBACKS.cancel },
        ],
      ],
    };
  }

  async function startUpdate(ctx: BotContext): Promise<void> {
    const bot = await currentBot(ctx);
    if (!bot || !ctx.from) return;
    if (bot.kind === "primary") {
      await answer(ctx, ctx.t("tenants-updatebot-primary"));
      return;
    }
    if (bot.kind === "managed") {
      await answer(
        ctx,
        ctx.t("tenants-rotate-managed-confirm", { username: bot.username }),
        confirmRotateKeyboard(ctx),
      );
      return;
    }
    await pendingInput.set(bot.id, ctx.from.id, { kind: ROTATE_TOKEN_INPUT, ref: bot.id });
    await answer(ctx, ctx.t("tenants-updatebot-ask"), {
      inline_keyboard: [[{ text: ctx.t("common-btn-cancel"), callback_data: CALLBACKS.cancel }]],
    });
  }

  composer.command("bot", showCard);
  composer.command("settings", showCard);
  composer.callbackQuery(CALLBACKS.card, showCard);
  composer.command("updatebot", startUpdate);
  composer.callbackQuery(CALLBACKS.token, startUpdate);

  composer.callbackQuery(CALLBACKS.rotate, async (ctx) => {
    const bot = await currentBot(ctx);
    if (!bot) return;
    await answer(
      ctx,
      ctx.t("tenants-rotate-managed-confirm", { username: bot.username }),
      confirmRotateKeyboard(ctx),
    );
  });

  composer.callbackQuery(CALLBACKS.rotateYes, async (ctx) => {
    if (!ctx.tenant) return;
    await ctx.answerCallbackQuery();
    const result = await bots.rotateManagedToken(ctx.tenant, ctx.botRecord.id);
    const text = result.ok
      ? ctx.t("tenants-token-rotated")
      : ctx.t(result.error.messageKey, result.error.params as never);
    await replyWithFreshApi(ctx, text);
  });

  composer.callbackQuery(CALLBACKS.cancel, async (ctx) => {
    await pendingInput.clear(ctx.botRecord.id, ctx.from.id);
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageText(ctx.t("common-cancelled"));
    } catch (error) {
      ctx.log.debug({ telegram: describeTelegramError(error) }, "cancel message not edited");
    }
  });

  /** After a rotation the old token may be revoked, so answer through the registry. */
  async function freshApi(ctx: BotContext): Promise<Api> {
    return (await registry.getApi(ctx.botRecord.id)) ?? ctx.api;
  }

  async function replyWithFreshApi(ctx: BotContext, text: string): Promise<void> {
    if (!ctx.chat) return;
    try {
      await (await freshApi(ctx)).sendMessage(ctx.chat.id, text);
    } catch (error) {
      ctx.log.warn({ telegram: describeTelegramError(error) }, "rotation reply not sent");
    }
  }

  composer.chatType("private").on("message:text", async (ctx, next) => {
    const botId = ctx.botRecord.id;
    const pending = await pendingInput.peek(botId, ctx.from.id);
    if (pending?.kind !== ROTATE_TOKEN_INPUT || pending.ref !== botId || !ctx.tenant) {
      return next();
    }
    if (ctx.message.text.startsWith("/")) {
      ctx.log.debug("rotate-token input ignored: command");
      return next();
    }
    await pendingInput.take(botId, ctx.from.id);
    const messageId = ctx.message.message_id;
    let deleted = await ctx.deleteMessage().then(
      () => true,
      () => false,
    );

    const result = await bots.rotateToken(ctx.tenant, botId, ctx.message.text.trim());
    const api = result.ok ? await freshApi(ctx) : ctx.api;
    if (!deleted) {
      deleted = await api.deleteMessage(ctx.chat.id, messageId).then(
        () => true,
        (error: unknown) => {
          ctx.log.warn(
            { telegramUserId: ctx.from.id, telegram: describeTelegramError(error) },
            "token message not deleted",
          );
          return false;
        },
      );
    }

    const send = async (text: string) => {
      try {
        await api.sendMessage(ctx.chat.id, text);
      } catch (error) {
        ctx.log.warn({ telegram: describeTelegramError(error) }, "rotation reply not sent");
      }
    };
    if (!deleted) await send(ctx.t("tenants-token-delete-failed"));
    if (result.ok) {
      await send(ctx.t("tenants-token-rotated"));
      return;
    }
    await send(ctx.t(result.error.messageKey, result.error.params as never));
    if (result.error.code === "bot_token_invalid_format") {
      await pendingInput.set(botId, ctx.from.id, { kind: ROTATE_TOKEN_INPUT, ref: botId });
    }
  });

  return composer;
}
