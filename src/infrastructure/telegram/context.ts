import type { ConversationFlavor } from "@grammyjs/conversations";
import type { Context, MiddlewareFn } from "grammy";

import type { TenantContext } from "../../shared/index.js";
import type { I18n, I18nParams, Locale } from "../i18n/index.js";
import { childLogger, type Logger } from "../logger/index.js";

export type BotKind = "primary" | "managed" | "token";

/** The stored bot an update arrived for (no token). */
export interface BotRecordView {
  readonly id: string;
  readonly tenantId: string;
  readonly telegramBotId: number;
  readonly username: string;
  readonly kind: BotKind;
}

export interface BotContextExtras {
  /** Set by the access middleware once the sender is resolved (Task 12). */
  tenant?: TenantContext;
  botRecord: BotRecordView;
  /** Logger with `botId`, `tenantId` and `updateId`. */
  log: Logger;
  locale: Locale;
  t(key: string, params?: I18nParams): string;
}

export type BotContext = ConversationFlavor<Context & BotContextExtras>;
/** Context inside conversations (no conversation controls). */
export type BotConversationContext = Context & BotContextExtras;

export interface ContextExtrasOptions {
  readonly record: BotRecordView;
  readonly i18n: I18n;
  readonly logger: Logger;
}

/** First middleware of every bot: record, logger, locale and `ctx.t`. */
export function createContextExtrasMiddleware(
  options: ContextExtrasOptions,
): MiddlewareFn<BotContext> {
  const { record, i18n } = options;
  return async (ctx, next) => {
    ctx.botRecord = record;
    ctx.locale = i18n.negotiate(ctx.from?.language_code);
    // Reads ctx.locale at call time, so later middleware can switch the language.
    ctx.t = (key, params) => i18n.t(ctx.locale, key, params);
    ctx.log = childLogger(options.logger, {
      botId: record.id,
      tenantId: record.tenantId,
      updateId: ctx.update.update_id,
    });
    await next();
  };
}
