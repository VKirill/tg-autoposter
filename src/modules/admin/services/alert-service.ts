import type { Redis } from "ioredis";
import type { Api } from "grammy";

import type { AppConfig } from "../../../infrastructure/config/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotRateLimiter } from "../../../infrastructure/queue/index.js";
import { BotUnavailableError, type BotRegistry } from "../../../infrastructure/telegram/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { TenantsModule } from "../../tenants/index.js";

export type AlertKind =
  | "job_failed"
  | "queue_backlog"
  | "queue_backlog_resolved"
  | "publish_lag"
  | "primary_bot_webhook_error"
  | "primary_bot_revoked"
  | "tenant_bots_problems"
  | "worker_heartbeat_missing"
  | "worker_heartbeat_restored"
  | "daily_digest";

export interface AlertInput {
  readonly kind: AlertKind;
  readonly key: string;
  readonly severity: "critical" | "warning" | "info";
  readonly params: Readonly<Record<string, string | number>>;
}

export interface AlertService {
  raise(input: AlertInput): Promise<"sent" | "deduped" | "undeliverable">;
}

export interface AlertServiceDeps {
  readonly redis: Redis;
  readonly logger: Logger;
  readonly config: Pick<AppConfig, "alertChatId" | "defaultLocale">;
  readonly i18n: I18n;
  readonly tenants: TenantsModule;
  readonly registry: BotRegistry;
  readonly rateLimiter: BotRateLimiter;
  readonly clock?: Clock;
}

const DEDUPE_TTL_SECONDS = 1_800;
const ALERT_LOG_KEY = "admin:alerts:log";
const ALERT_LOG_LIMIT = 500;
const MAX_RATE_LIMIT_WAIT_MS = 5_000;

interface Recipient {
  readonly chatId: number;
  readonly locale: Locale;
}

function dedupeKeyOf(input: Pick<AlertInput, "kind" | "key">): string {
  return `admin:alert:dedupe:${input.kind}:${input.key}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Delivers deduplicated instance alerts through the primary bot. */
export function createAlertService(deps: AlertServiceDeps): AlertService {
  const logger = deps.logger.child({ component: "alerts" });
  const clock = deps.clock ?? systemClock;

  async function recipients(): Promise<Recipient[]> {
    if (deps.config.alertChatId !== undefined) {
      return [{ chatId: deps.config.alertChatId, locale: deps.config.defaultLocale }];
    }
    const ids = await deps.tenants.instance.listInstanceAdminIds();
    return Promise.all(
      [...new Set(ids)].map(async (chatId) => ({
        chatId,
        locale: await deps.tenants.getUserLocale(chatId),
      })),
    );
  }

  async function deliver(
    input: AlertInput,
    api: Api,
    primaryBotId: string,
    recipient: Recipient,
  ): Promise<boolean> {
    try {
      const chatType = recipient.chatId < 0 ? "group" : "private";
      const decision = await deps.rateLimiter.acquire(primaryBotId, recipient.chatId, chatType);
      if (!decision.ok) await sleep(Math.min(decision.waitMs, MAX_RATE_LIMIT_WAIT_MS));
      const text = deps.i18n.t(recipient.locale, `alert-${input.kind}`, input.params);
      await api.sendMessage(recipient.chatId, text, {
        link_preview_options: { is_disabled: true },
      });
      return true;
    } catch (error) {
      logger.warn(
        { kind: input.kind, chatId: recipient.chatId, err: error },
        "alert delivery failed",
      );
      return false;
    }
  }

  return {
    async raise(input) {
      try {
        const dedupeKey = dedupeKeyOf(input);
        const first = await deps.redis.set(dedupeKey, "1", "EX", DEDUPE_TTL_SECONDS, "NX");
        if (first !== "OK") {
          logger.debug({ kind: input.kind, key: input.key }, "alert deduplicated");
          return "deduped";
        }

        const entry = JSON.stringify({
          at: clock.now().toISOString(),
          kind: input.kind,
          key: input.key,
          severity: input.severity,
        });
        await deps.redis
          .multi()
          .lpush(ALERT_LOG_KEY, entry)
          .ltrim(ALERT_LOG_KEY, 0, ALERT_LOG_LIMIT - 1)
          .exec();

        const targets = await recipients();
        const primary = await deps.tenants.instance.getPrimaryBot();
        if (!primary) {
          logger.error(
            { kind: input.kind, key: input.key, reason: "no_primary_bot" },
            "alert undeliverable",
          );
          return "undeliverable";
        }

        let api;
        try {
          api = (await deps.registry.require(primary.id)).api;
        } catch (error) {
          if (error instanceof BotUnavailableError) {
            logger.error(
              { kind: input.kind, key: input.key, reason: "bot_unavailable" },
              "alert undeliverable",
            );
            return "undeliverable";
          }
          throw error;
        }

        let delivered = 0;
        for (const recipient of targets) {
          if (await deliver(input, api, primary.id, recipient)) delivered += 1;
        }
        if (delivered === 0) return "undeliverable";
        logger.info(
          { kind: input.kind, key: input.key, severity: input.severity, recipients: delivered },
          "alert sent",
        );
        return "sent";
      } catch (error) {
        logger.error({ kind: input.kind, key: input.key, err: error }, "alert failed");
        return "undeliverable";
      }
    },
  };
}
