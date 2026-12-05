import { Composer } from "grammy";

import {
  describeTelegramError,
  isBotTokenFormat,
  mainMenuRow,
  type BotContext,
  type PendingInputStore,
} from "../../../infrastructure/telegram/index.js";
import type { AccessService } from "../services/access-service.js";
import type { InstanceService } from "../services/instance-service.js";
import type { OnboardingService } from "../services/onboarding-service.js";
import { hasTenantAccess } from "./access.js";
import {
  ONBOARDING_CALLBACKS,
  cancelKeyboard,
  createBotKeyboard,
  openBotKeyboard,
  pasteTokenKeyboard,
  sourceCodeKeyboard,
  yourBotsKeyboard,
} from "./keyboards.js";

export const CONNECT_TOKEN_INPUT = "connect-token";

export interface OnboardingComposerDeps {
  readonly config: { readonly hostedMode: boolean; readonly sourceCodeUrl: string };
  readonly instance: InstanceService;
  readonly access: AccessService;
  readonly onboarding: OnboardingService;
  readonly pendingInput: PendingInputStore;
}

/**
 * Primary bot only: routes `/start` by the instance access table, runs the
 * hosted onboarding guide and connects pasted or managed bots.
 */
export function createOnboardingComposer(deps: OnboardingComposerDeps): Composer<BotContext> {
  const { config, instance, access, onboarding, pendingInput } = deps;
  const composer = new Composer<BotContext>();
  const privateChats = composer.chatType("private");

  async function showGuide(ctx: BotContext, userId: number): Promise<void> {
    const t = ctx.t;
    const bots = await onboarding.botsOfUser(userId);
    if (bots.length > 0) {
      await ctx.reply(t("tenants-your-bots"), {
        reply_markup: yourBotsKeyboard(
          t,
          bots.map((bot) => bot.username),
        ),
      });
    } else {
      await ctx.reply(t("tenants-onboarding-guide"), { reply_markup: createBotKeyboard(t) });
      await ctx.reply(t("tenants-onboarding-paste-hint"), { reply_markup: pasteTokenKeyboard(t) });
    }
    ctx.log.info({ telegramUserId: userId, bots: bots.length }, "onboarding guide shown");
  }

  privateChats.command("start", async (ctx, next) => {
    if (ctx.match.trim() !== "") return next();
    const access = await instance.resolvePrimaryAccess(ctx.from.id);
    ctx.log.debug({ telegramUserId: ctx.from.id, access }, "primary access resolved");
    switch (access) {
      case "admin":
        await instance.refreshAdminCommands(ctx.api, ctx.from.id);
        return next();
      case "claimed_now":
        await instance.refreshAdminCommands(ctx.api, ctx.from.id);
        await ctx.reply(ctx.t("tenants-owner-claimed"));
        return next();
      case "onboarding":
        return showGuide(ctx, ctx.from.id);
      case "private":
        await ctx.reply(ctx.t("tenants-private-instance"), {
          reply_markup: sourceCodeKeyboard(ctx.t, config.sourceCodeUrl),
        });
        return;
    }
  });

  composer.callbackQuery(ONBOARDING_CALLBACKS.paste, async (ctx) => {
    if (!config.hostedMode) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    await ctx.answerCallbackQuery();
    await pendingInput.set(ctx.botRecord.id, ctx.from.id, { kind: CONNECT_TOKEN_INPUT });
    await ctx.reply(ctx.t("tenants-token-ask"), { reply_markup: cancelKeyboard(ctx.t) });
  });

  async function navigationAfterInput(ctx: BotContext) {
    if (await hasTenantAccess(ctx, access)) return { inline_keyboard: [mainMenuRow(ctx.t)] };
    if (!config.hostedMode) return sourceCodeKeyboard(ctx.t, config.sourceCodeUrl);
    return pasteTokenKeyboard(ctx.t);
  }

  composer.callbackQuery(ONBOARDING_CALLBACKS.cancel, async (ctx) => {
    await pendingInput.clear(ctx.botRecord.id, ctx.from.id);
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageText(ctx.t("common-cancelled"), {
        reply_markup: await navigationAfterInput(ctx),
      });
    } catch (error) {
      ctx.log.debug({ telegram: describeTelegramError(error) }, "cancel message not edited");
    }
    ctx.log.debug({ screen: "onboarding", origin: "paste-token" }, "tenants dialog cancelled");
  });

  privateChats.on("message:text", async (ctx, next) => {
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) return next();
    const botId = ctx.botRecord.id;
    const userId = ctx.from.id;
    const pending = await pendingInput.peek(botId, userId);
    if (
      text === ctx.t("common-btn-cancel") &&
      config.hostedMode &&
      (!pending || pending.kind === CONNECT_TOKEN_INPUT) &&
      !(await hasTenantAccess(ctx, access))
    ) {
      await pendingInput.clear(botId, userId);
      await ctx.reply(ctx.t("common-cancelled"), {
        reply_markup: { remove_keyboard: true as const },
      });
      await ctx.reply(ctx.t("tenants-onboarding-paste-hint"), {
        reply_markup: pasteTokenKeyboard(ctx.t),
      });
      ctx.log.debug(
        { screen: "onboarding", origin: "managed-bot-keyboard" },
        "tenants dialog cancelled",
      );
      return;
    }
    const looksLikeToken = isBotTokenFormat(text);
    if (!(pending?.kind === CONNECT_TOKEN_INPUT || (!pending && looksLikeToken))) return next();

    await pendingInput.take(botId, userId);
    try {
      await ctx.deleteMessage();
    } catch (error) {
      ctx.log.warn(
        { telegramUserId: userId, telegram: describeTelegramError(error) },
        "token message not deleted",
      );
      await ctx.reply(ctx.t("tenants-token-delete-failed"));
    }

    if (!config.hostedMode) {
      await ctx.reply(ctx.t("tenants-token-not-accepted"), {
        reply_markup: await navigationAfterInput(ctx),
      });
      return;
    }
    if (!looksLikeToken) {
      await ctx.reply(ctx.t("tenants-error-token-format"), { reply_markup: cancelKeyboard(ctx.t) });
      await pendingInput.set(botId, userId, { kind: CONNECT_TOKEN_INPUT });
      return;
    }

    const result = await onboarding.connectPastedToken(ctx.from, text);
    if (!result.ok) {
      await ctx.reply(ctx.t(result.error.messageKey, result.error.params as never), {
        reply_markup: await navigationAfterInput(ctx),
      });
      return;
    }
    const { username } = result.value;
    await ctx.reply(ctx.t("tenants-token-connected", { username }), {
      reply_markup: openBotKeyboard(ctx.t, [username]),
    });
  });

  composer.on("managed_bot", async (ctx) => {
    await onboarding.handleManagedBot(ctx.api, ctx.update.managed_bot);
  });

  // The `managed_bot` update does the work; the service message needs no reply.
  composer.on("message:managed_bot_created", () => {});

  return composer;
}
