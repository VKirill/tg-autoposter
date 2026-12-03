import type { Api } from "grammy";

import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  type JobRegistration,
  type SchedulerRegistration,
} from "../../../infrastructure/queue/index.js";
import {
  BotUnavailableError,
  describeTelegramError,
  isTokenRejected,
  type BotRegistry,
} from "../../../infrastructure/telegram/index.js";
import { HOUR_MS, systemClock, type Clock } from "../../../shared/index.js";
import { evaluateWebhookHealth } from "../models/webhook-health.js";
import type { UpdatesTarget } from "../services/bot-registration.js";
import type { BotService, BotView } from "../services/bot-service.js";
import type { OwnerNotifier } from "../services/owner-notifier.js";

export const WEBHOOK_HEALTH_JOB = "webhook-health";
const PARALLEL_BOTS = 5;
const BACKLOG_WARN = 1_000;

export const webhookHealthScheduler: SchedulerRegistration = {
  queue: QUEUE_NAMES.maintenance,
  schedulerId: "maintenance-webhook-health",
  repeat: { everyMs: HOUR_MS },
  jobName: WEBHOOK_HEALTH_JOB,
};

export interface WebhookHealthSummary {
  checked: number;
  revoked: number;
  escalated: number;
  cleared: number;
}

type Outcome = "ok" | "revoked" | "escalated" | "cleared";

export interface WebhookHealthDeps {
  readonly bots: BotService;
  readonly notifier: OwnerNotifier;
  readonly registry: BotRegistry;
  readonly updates: UpdatesTarget;
  readonly logger: Logger;
  readonly clock?: Clock;
}

/** Hourly check of every running bot: revoked tokens, failing or stolen webhooks. */
export function createWebhookHealthJob(deps: WebhookHealthDeps): {
  registration: JobRegistration;
  run(): Promise<WebhookHealthSummary>;
} {
  const { bots, notifier, registry, updates } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "webhook-health" });

  async function revokedPath(bot: BotView): Promise<Outcome> {
    if (bot.kind === "primary") {
      log.error({ botId: bot.id }, "primary bot token revoked");
      return "ok";
    }
    if (bot.kind === "managed") {
      for (const mode of ["fetch", "replace"] as const) {
        try {
          const result = await bots.refreshManagedToken(bot.id, mode);
          if (result.ok && !result.value.unchanged) {
            log.info(
              { tenantId: bot.tenantId, botId: bot.id, mode },
              "managed bot token recovered",
            );
            await notifier.notifyOwner(bot.tenantId, "tenants-notify-managed-refreshed", {
              username: bot.username,
            });
            return "ok";
          }
        } catch (error) {
          log.warn(
            { botId: bot.id, mode, telegram: describeTelegramError(error) },
            "managed bot token refresh failed",
          );
        }
      }
    }
    await bots.markRevoked(bot.id);
    await notifier.notifyOwner(bot.tenantId, "tenants-notify-bot-revoked", {
      username: bot.username,
    });
    return "revoked";
  }

  async function checkWebhook(bot: BotView, api: Api, publicBaseUrl: string): Promise<Outcome> {
    const info = await api.getWebhookInfo();
    const now = clock.now();
    const expectedUrlPrefix = `${publicBaseUrl.replace(/\/+$/, "")}/webhook/${bot.id}/`;
    const url = info.url ?? "";
    const decision = evaluateWebhookHealth({
      status: bot.status,
      storedError: bot.lastError,
      storedErrorAt: bot.lastErrorAt,
      info: {
        url,
        ...(info.last_error_message !== undefined
          ? { lastErrorMessage: info.last_error_message }
          : {}),
        ...(info.last_error_date !== undefined ? { lastErrorDate: info.last_error_date } : {}),
      },
      expectedUrlPrefix,
      now,
    });
    log.debug(
      { botId: bot.id, action: decision.action, urlMatches: url.startsWith(expectedUrlPrefix) },
      "webhook health evaluated",
    );
    if (info.pending_update_count > BACKLOG_WARN) {
      log.warn({ botId: bot.id, pending: info.pending_update_count }, "webhook backlog");
    }

    switch (decision.action) {
      case "record":
        await bots.applyHealth(bot.id, { lastError: decision.error ?? null, lastErrorAt: now });
        return "ok";
      case "escalate":
        await bots.applyHealth(bot.id, { status: "error" });
        await notifier.notifyOwner(bot.tenantId, "tenants-notify-bot-error", {
          username: bot.username,
          error: decision.error ?? "",
        });
        return "escalated";
      case "clear":
        await bots.applyHealth(bot.id, { status: "active", lastError: null, lastErrorAt: null });
        return "cleared";
      case "url_mismatch":
        await bots.applyHealth(bot.id, {
          status: "error",
          lastError: "webhook_url_changed",
          lastErrorAt: now,
        });
        if (bot.status === "active") {
          await notifier.notifyOwner(bot.tenantId, "tenants-notify-webhook-url-changed", {
            username: bot.username,
          });
          return "escalated";
        }
        return "ok";
      case "ok":
        return "ok";
    }
  }

  async function checkBot(botId: string): Promise<Outcome> {
    const bot = await bots.getBotSystem(botId);
    if (!bot || (bot.status !== "active" && bot.status !== "error")) return "ok";
    let api: Api;
    try {
      api = (await registry.require(botId)).api;
    } catch (error) {
      if (error instanceof BotUnavailableError) return "ok";
      throw error;
    }
    try {
      if (updates.mode === "polling") {
        await api.getMe();
        return "ok";
      }
      return await checkWebhook(bot, api, updates.publicBaseUrl);
    } catch (error) {
      if (isTokenRejected(error)) return revokedPath(bot);
      throw error;
    }
  }

  async function run(): Promise<WebhookHealthSummary> {
    const summary: WebhookHealthSummary = { checked: 0, revoked: 0, escalated: 0, cleared: 0 };
    const ids = await bots.listActiveBotIds();
    for (let index = 0; index < ids.length; index += PARALLEL_BOTS) {
      const batch = ids.slice(index, index + PARALLEL_BOTS);
      const results = await Promise.allSettled(batch.map((id) => checkBot(id)));
      results.forEach((result, position) => {
        summary.checked += 1;
        if (result.status === "rejected") {
          log.warn(
            { botId: batch[position], telegram: describeTelegramError(result.reason) },
            "webhook health check failed",
          );
          return;
        }
        if (result.value === "revoked") summary.revoked += 1;
        if (result.value === "escalated") summary.escalated += 1;
        if (result.value === "cleared") summary.cleared += 1;
      });
    }
    log.info({ ...summary }, "webhook health checked");
    return summary;
  }

  return {
    registration: { queue: QUEUE_NAMES.maintenance, name: WEBHOOK_HEALTH_JOB, handle: () => run() },
    run,
  };
}
