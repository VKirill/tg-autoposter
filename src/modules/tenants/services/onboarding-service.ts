import type { Api } from "grammy";
import type { User } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { DomainError, Result } from "../../../shared/index.js";
import { tenantRepository } from "../repositories/tenant-repository.js";
import type { BotService, BotView } from "./bot-service.js";

export interface ManagedBotEvent {
  readonly user: User;
  readonly bot: User;
}

export interface OnboardingService {
  /** Running bots of the tenant the user owns. */
  botsOfUser(userId: number): Promise<readonly BotView[]>;
  connectPastedToken(user: User, token: string): Promise<Result<BotView, DomainError>>;
  /** `managed_bot` update on the primary bot; `api` is the primary bot's Api. */
  handleManagedBot(api: Api, event: ManagedBotEvent): Promise<void>;
}

export interface OnboardingServiceDeps {
  readonly db: Database;
  readonly hostedMode: boolean;
  readonly bots: BotService;
  readonly i18n: I18n;
  readonly logger: Logger;
}

function openBotMarkup(text: string, username: string) {
  return { inline_keyboard: [[{ text, url: `https://t.me/${username}` }]] };
}

/** Hosted onboarding: connect a pasted token or a bot created through Telegram. */
export function createOnboardingService(deps: OnboardingServiceDeps): OnboardingService {
  const { db, bots, i18n } = deps;
  const log = deps.logger.child({ component: "onboarding" });

  async function send(api: Api, userId: number, text: string, extra: object = {}): Promise<void> {
    try {
      await api.sendMessage(userId, text, extra);
    } catch (error) {
      log.warn(
        { telegramUserId: userId, telegram: describeTelegramError(error) },
        "onboarding message not sent",
      );
    }
  }

  return {
    async botsOfUser(userId) {
      const tenant = await tenantRepository.findByOwner(db, userId);
      if (!tenant) return [];
      const all = await bots.listTenantBots(tenant.id);
      return all.filter((bot) => bot.status === "active" || bot.status === "error");
    },

    async connectPastedToken(user, token) {
      const result = await bots.connectBotByToken(
        { kind: "owner", telegramUserId: user.id },
        token,
        "token",
      );
      if (result.ok) {
        log.info(
          { tenantId: result.value.tenantId, botId: result.value.id, kind: "token" },
          "tenant bot connected via onboarding",
        );
      }
      return result;
    },

    async handleManagedBot(api, { user, bot }) {
      if (!deps.hostedMode) {
        log.warn({ telegramBotId: bot.id }, "managed bot update ignored: hosted mode off");
        return;
      }
      const locale = i18n.negotiate(user.language_code);
      const t = (key: string, params?: Record<string, string>) => i18n.t(locale, key, params);
      const existing = await bots.getBotByTelegramId(bot.id);

      if (existing) {
        const tenant = await tenantRepository.findById(db, existing.tenantId);
        if (existing.kind === "managed" && tenant?.ownerTelegramUserId === user.id) {
          const refreshed = await bots.refreshManagedToken(existing.id, "fetch");
          if (!refreshed.ok) {
            log.warn(
              { botId: existing.id, code: refreshed.error.code },
              "managed bot token refresh failed",
            );
            await send(
              api,
              user.id,
              t(refreshed.error.messageKey, refreshed.error.params as never),
            );
          }
          return;
        }
        await bots.disableForOwnerChange(existing.id);
        log.warn(
          { tenantId: existing.tenantId, botId: existing.id, telegramUserId: user.id },
          "managed bot owner changed",
        );
        await send(
          api,
          user.id,
          t("tenants-managed-owner-changed", { username: existing.username }),
        );
        return;
      }

      let token: string;
      try {
        token = await api.getManagedBotToken(bot.id);
      } catch (error) {
        log.error(
          { telegramBotId: bot.id, telegram: describeTelegramError(error) },
          "managed bot token fetch failed",
        );
        await send(api, user.id, t("tenants-error-managed-token"));
        return;
      }

      const result = await bots.connectBotByToken(
        { kind: "owner", telegramUserId: user.id },
        token,
        "managed",
      );
      if (!result.ok) {
        await send(api, user.id, t(result.error.messageKey, result.error.params as never));
        return;
      }
      const { username } = result.value;
      log.info(
        { tenantId: result.value.tenantId, botId: result.value.id, kind: "managed" },
        "tenant bot connected via onboarding",
      );
      await send(api, user.id, t("tenants-managed-connected", { username }), {
        reply_markup: { remove_keyboard: true },
      });
      await send(api, user.id, `@${username}`, {
        reply_markup: openBotMarkup(t("tenants-btn-open-bot", { username }), username),
      });
    },
  };
}
