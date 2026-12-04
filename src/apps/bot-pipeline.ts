import { conversations } from "@grammyjs/conversations";
import type { Bot, Composer, MiddlewareFn } from "grammy";
import type { Redis } from "ioredis";

import type { I18n, Locale } from "../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../infrastructure/logger/index.js";
import {
  conversationStorageFor,
  createContextExtrasMiddleware,
  describeTelegramError,
  type BotContext,
  type BotConversationContext,
  type BotInstaller,
  type BotRecordView,
} from "../infrastructure/telegram/index.js";
import type { TenantsModule } from "../modules/tenants/index.js";
import { DomainError, type TenantContext } from "../shared/index.js";

export interface BotPipelineDeps {
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly redis: Redis;
  readonly tenants: Pick<
    TenantsModule,
    "userMiddleware" | "onboardingComposer" | "preAccessComposer" | "accessMiddleware" | "composer"
  >;
  /** Public subscriber callbacks; after pre-access handlers, before the tenant gate. */
  readonly publicComposers: readonly Composer<BotContext>[];
  /** Feature module composers in the documented order (index.md, Modules). */
  readonly moduleComposers: readonly Composer<BotContext>[];
}

/** Turns any handler failure into a short answer; never rethrows. */
export function createErrorBoundary(): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    // A callback answered before the failure no longer shows a toast, so the
    // error has to go to the chat instead.
    let callbackAnswered = false;
    if (ctx.callbackQuery) {
      const answer = ctx.answerCallbackQuery.bind(ctx);
      ctx.answerCallbackQuery = (...args) => {
        callbackAnswered = true;
        return answer(...args);
      };
    }
    try {
      await next();
    } catch (error) {
      let text: string;
      if (error instanceof DomainError) {
        ctx.log.warn({ code: error.code, updateId: ctx.update.update_id }, "update rejected");
        text = ctx.t(error.messageKey, error.params as never);
      } else {
        const telegram = describeTelegramError(error);
        ctx.log.error(
          {
            updateId: ctx.update.update_id,
            telegram,
            ...(telegram.kind === "other" ? { err: error } : {}),
          },
          "update handler failed",
        );
        text = ctx.t("common-error-generic");
      }
      try {
        if (ctx.callbackQuery && !callbackAnswered) {
          await ctx.answerCallbackQuery({ text });
        } else if (ctx.chat?.type === "private") {
          await ctx.reply(text);
        }
      } catch (replyError) {
        ctx.log.warn({ telegram: describeTelegramError(replyError) }, "error reply failed");
      }
    }
  };
}

interface ConversationSnapshot {
  readonly locale: Locale;
  readonly tenant: TenantContext | null;
}

/** Rebuilds `botRecord`, `t`, `log` and `tenant` inside a conversation replay. */
function extrasFromSnapshot(
  snapshot: ConversationSnapshot,
  record: BotRecordView,
  i18n: I18n,
  logger: Logger,
): MiddlewareFn<BotConversationContext> {
  return async (ctx, next) => {
    ctx.botRecord = record;
    ctx.locale = snapshot.locale;
    ctx.t = (key, params) => i18n.t(ctx.locale, key, params);
    ctx.log = childLogger(logger, {
      botId: record.id,
      tenantId: record.tenantId,
      updateId: ctx.update.update_id,
    });
    if (snapshot.tenant) ctx.tenant = snapshot.tenant;
    await next();
  };
}

/** The handler chain every bot gets when the registry builds it. */
export function createBotPipeline(deps: BotPipelineDeps): { install: BotInstaller } {
  const { i18n, logger, redis, tenants } = deps;

  function install(bot: Bot<BotContext>, record: BotRecordView): void {
    bot.use(createContextExtrasMiddleware({ record, i18n, logger }));
    bot.use(createErrorBoundary());
    bot.use(tenants.userMiddleware);
    if (record.kind === "primary") bot.use(tenants.onboardingComposer);
    bot.use(tenants.preAccessComposer);
    for (const composer of deps.publicComposers) bot.use(composer);
    bot.use(tenants.accessMiddleware);
    bot.use(
      conversations<BotContext, BotConversationContext>({
        storage: conversationStorageFor(redis, record.id),
        plugins: async (conversation) => {
          const snapshot = await conversation.external((outer): ConversationSnapshot => ({
            locale: outer.locale,
            tenant: outer.tenant ?? null,
          }));
          return [extrasFromSnapshot(snapshot, record, i18n, logger)];
        },
      }),
    );
    bot.use(tenants.composer);
    for (const composer of deps.moduleComposers) bot.use(composer);

    bot.catch((error) => {
      logger.error(
        {
          botId: record.id,
          tenantId: record.tenantId,
          telegram: describeTelegramError(error.error),
        },
        "polling update failed",
      );
    });
  }

  return { install };
}
