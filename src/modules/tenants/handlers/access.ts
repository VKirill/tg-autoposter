import type { MiddlewareFn } from "grammy";

import { childLogger } from "../../../infrastructure/logger/index.js";
import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { AccessService } from "../services/access-service.js";
import type { InstanceService } from "../services/instance-service.js";
import type { TelegramUserService } from "../services/telegram-user-service.js";
import { botUrl, sourceCodeKeyboard } from "./keyboards.js";

/** Records the sender and applies the language chosen in /lang. */
export function createUserMiddleware(users: TelegramUserService): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    if (ctx.from && !ctx.from.is_bot) {
      const stored = await users.touch(ctx.from);
      ctx.locale = stored.language ?? ctx.locale;
    }
    await next();
  };
}

const START_WITH_PAYLOAD = /^\/start(@\w+)?\s+\S/;

export interface AccessMiddlewareDeps {
  readonly access: AccessService;
  readonly instance: InstanceService;
  readonly config: { readonly hostedMode: boolean; readonly sourceCodeUrl: string };
}

/** True when the sender may use this bot, including before the access middleware ran. */
export async function hasTenantAccess(ctx: BotContext, access: AccessService): Promise<boolean> {
  if (ctx.tenant) return true;
  if (!ctx.from) return false;
  return (await access.resolveTenantContext(ctx.botRecord, ctx.from.id)) !== null;
}

/**
 * Sets `ctx.tenant` for owners, admins and channel members. In private chats
 * everyone else is stopped here; other updates always pass through.
 */
export function createAccessMiddleware(deps: AccessMiddlewareDeps): MiddlewareFn<BotContext> {
  const { access, instance, config } = deps;

  async function deny(ctx: BotContext): Promise<void> {
    const t = ctx.t;
    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery({ text: t("tenants-access-denied-short"), show_alert: true });
      return;
    }
    if (ctx.botRecord.kind === "primary") {
      if (config.hostedMode) {
        await ctx.reply(t("tenants-onboarding-hint"));
      } else {
        await ctx.reply(t("tenants-private-instance"), {
          reply_markup: sourceCodeKeyboard(t, config.sourceCodeUrl),
        });
      }
      return;
    }
    const primary = config.hostedMode ? await instance.getPrimaryBot() : null;
    await ctx.reply(
      t("tenants-bot-private"),
      primary
        ? {
            reply_markup: {
              inline_keyboard: [
                [{ text: t("tenants-btn-get-own-bot"), url: botUrl(primary.username) }],
              ],
            },
          }
        : {},
    );
  }

  return async (ctx, next) => {
    if (ctx.from) {
      const tenant = await access.resolveTenantContext(ctx.botRecord, ctx.from.id);
      if (tenant) {
        ctx.tenant = tenant;
        ctx.log = childLogger(ctx.log, { role: tenant.role });
      }
    }
    if (ctx.chat?.type !== "private") return next();
    if (ctx.tenant) return next();
    if (START_WITH_PAYLOAD.test(ctx.message?.text ?? "")) return next();
    if (ctx.botRecord.kind === "primary" && ctx.message?.text?.split(/\s/, 1)[0] === "/admin") {
      return next();
    }
    if (ctx.myChatMember?.chat.type === "private") return next();

    ctx.log.debug({ telegramUserId: ctx.from?.id }, "access denied");
    await deny(ctx);
  };
}
