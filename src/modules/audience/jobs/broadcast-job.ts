import { DelayedError, type Job } from "bullmq";
import { GrammyError, HttpError } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import { deferJob, type BotRateLimiter } from "../../../infrastructure/queue/index.js";
import { encodeCallbackData, systemClock, type Clock } from "../../../shared/index.js";
import type { BotApiProvider, BotHandle, TenantDirectory } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import {
  BROADCAST_PAGE_SIZE,
  CANCEL_CHECK_EVERY,
  INLINE_WAIT_MAX_MS,
  classifySendError,
  shouldEditProgress,
} from "../models/broadcast.js";
import { broadcastDeliveryRepository } from "../repositories/broadcast-delivery-repository.js";
import { broadcastRepository } from "../repositories/broadcast-repository.js";
import { subscriberRepository } from "../repositories/subscriber-repository.js";
import type { BroadcastRow } from "../schema.js";
import type { SubscriberService } from "../services/subscriber-service.js";

export interface BroadcastJobData {
  readonly broadcastId: string;
}

export interface BroadcastJobDeps {
  readonly db: Database;
  readonly posts: Pick<PostsApi, "contentToSendPlan" | "executeSendPlan">;
  readonly subscribers: SubscriberService;
  readonly botApi: BotApiProvider;
  readonly i18n: I18n;
  readonly tenantDirectory: Pick<TenantDirectory, "getUserLocale">;
  readonly rateLimiter: BotRateLimiter;
  readonly logger: Logger;
  readonly clock?: Clock;
}

interface Counters {
  sent: number;
  failed: number;
  blocked: number;
  unreachable: number;
}

function errorCause(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined ? error.cause : error;
}

function telegramError(error: unknown): {
  readonly errorCode: number;
  readonly description: string;
  readonly retryAfter?: number;
} | null {
  const cause = errorCause(error);
  if (!(cause instanceof GrammyError)) return null;
  return {
    errorCode: cause.error_code,
    description: cause.description,
    ...(cause.parameters.retry_after !== undefined
      ? { retryAfter: cause.parameters.retry_after }
      : {}),
  };
}

function sendErrorClass(error: unknown) {
  const telegram = telegramError(error);
  if (telegram) return classifySendError(telegram);
  if (errorCause(error) instanceof HttpError) return "retry" as const;
  return "retry" as const;
}

function retryAfterMs(error: unknown): number {
  return Math.max(50, (telegramError(error)?.retryAfter ?? 1) * 1000);
}

function errorCodeOf(error: unknown): number | undefined {
  return telegramError(error)?.errorCode;
}

function descriptionSlug(description: string): string {
  const slug = description
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug === "" ? "telegram-error" : slug;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentOf(processed: number, total: number): number {
  if (total <= 0) return 100;
  return Math.min(100, Math.floor((processed * 100) / total));
}

function progressText(
  i18n: I18n,
  locale: Locale,
  number: number,
  processed: number,
  total: number,
): string {
  return i18n.t(locale, "audience-broadcast-progress", {
    number,
    processed,
    total,
    percent: percentOf(processed, total),
  });
}

function progressKeyboard(i18n: I18n, locale: Locale, number: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: i18n.t(locale, "audience-broadcast-cancel"),
          callback_data: encodeCallbackData("bc", number, "x"),
        },
      ],
    ],
  };
}

function formatDurationMs(ms: number): string {
  const secondsTotal = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(secondsTotal / 3600);
  const minutes = Math.floor((secondsTotal % 3600) / 60);
  const seconds = secondsTotal % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}

export function createBroadcastJobHandler(deps: BroadcastJobDeps) {
  const baseLog = deps.logger.child({ component: "broadcast-job" });
  const clock = deps.clock ?? systemClock;

  async function editProgress(
    handle: BotHandle,
    broadcast: BroadcastRow,
    text: string,
    replyMarkup: InlineKeyboardMarkup | undefined,
    log: Logger,
  ): Promise<void> {
    if (broadcast.progressChatId === null || broadcast.progressMessageId === null) return;
    try {
      await handle.api.raw.editMessageText({
        chat_id: broadcast.progressChatId,
        message_id: broadcast.progressMessageId,
        text,
        reply_markup: replyMarkup ?? { inline_keyboard: [] },
      } as Parameters<typeof handle.api.raw.editMessageText>[0]);
    } catch (error) {
      log.warn({ errorCode: errorCodeOf(error) }, "broadcast progress edit failed");
    }
  }

  return async function broadcastJob(job: Job, token: string | undefined): Promise<void> {
    const data = job.data as BroadcastJobData;
    const first = await broadcastRepository.getById(deps.db, data.broadcastId);
    if (!first) {
      baseLog.info({ broadcastId: data.broadcastId }, "broadcast skipped: missing");
      return;
    }
    const initialBroadcast = first;
    const log = childLogger(baseLog, {
      tenantId: initialBroadcast.tenantId,
      botId: initialBroadcast.botId,
      broadcastId: initialBroadcast.id,
      number: initialBroadcast.number,
    });

    async function markFailedOnLastAttempt(error: unknown): Promise<void> {
      if (error instanceof DelayedError) return;
      const attempts = typeof job.opts.attempts === "number" ? job.opts.attempts : 5;
      if (job.attemptsMade + 1 < attempts) return;
      const counts = await broadcastDeliveryRepository.countByStatus(deps.db, initialBroadcast.id);
      const failed = await broadcastRepository.transition(
        deps.db,
        initialBroadcast.tenantId,
        initialBroadcast.id,
        ["sending"],
        "failed",
        {
          finishedAt: clock.now(),
          sent: counts.sent,
          failed: counts.failed,
          blocked: counts.blocked,
          unreachable: counts.unreachable,
        },
      );
      if (!failed) return;
      try {
        const handle = await deps.botApi(initialBroadcast.botId);
        const locale = await deps.tenantDirectory.getUserLocale(initialBroadcast.createdBy);
        if (handle) {
          await editProgress(
            handle,
            failed,
            deps.i18n.t(locale, "audience-broadcast-failed", {
              number: failed.number,
              sent: counts.sent,
            }),
            undefined,
            log,
          );
        }
      } catch (nested) {
        log.warn({ err: nested }, "broadcast failure notice failed");
      }
    }

    try {
      await runBroadcastJob(initialBroadcast, log, job, token);
    } catch (error) {
      await markFailedOnLastAttempt(error);
      if (!(error instanceof DelayedError)) {
        log.error({ err: error }, "broadcast failed");
      }
      throw error;
    }
  };

  async function runBroadcastJob(
    initial: BroadcastRow,
    log: Logger,
    job: Job,
    token: string | undefined,
  ): Promise<void> {
    let broadcast = initial;
    if (["cancelled", "done", "failed"].includes(broadcast.status)) return;
    if (broadcast.status === "draft") {
      log.info("broadcast skipped: draft");
      return;
    }

    const handle = await deps.botApi(broadcast.botId);
    if (!handle) throw new Error("bot unavailable");
    const botHandle: BotHandle = handle;
    const locale = await deps.tenantDirectory.getUserLocale(broadcast.createdBy);

    if (broadcast.status === "scheduled") {
      const total = await subscriberRepository.countAudience(
        deps.db,
        broadcast.tenantId,
        broadcast.channelIds,
      );
      const started = await broadcastRepository.transition(
        deps.db,
        broadcast.tenantId,
        broadcast.id,
        ["scheduled"],
        "sending",
        { startedAt: clock.now(), total },
      );
      if (!started) {
        log.debug({ from: "scheduled", to: "sending" }, "broadcast transition skipped");
        return;
      }
      broadcast = started;
      log.info({ total }, "broadcast started");
    }

    let cursor = broadcast.cursorUserId;
    const total = broadcast.total;
    const deliveryCounts = await broadcastDeliveryRepository.countByStatus(deps.db, broadcast.id);
    const counters: Counters = {
      sent: deliveryCounts.sent,
      failed: deliveryCounts.failed,
      blocked: deliveryCounts.blocked,
      unreachable: deliveryCounts.unreachable,
    };
    let processed =
      deliveryCounts.pending +
      deliveryCounts.sent +
      deliveryCounts.failed +
      deliveryCounts.blocked +
      deliveryCounts.unreachable;

    if (broadcast.progressMessageId === null || broadcast.progressChatId === null) {
      try {
        const message = await botHandle.api.sendMessage(
          broadcast.createdBy,
          progressText(deps.i18n, locale, broadcast.number, processed, total),
          { reply_markup: progressKeyboard(deps.i18n, locale, broadcast.number) },
        );
        const saved = await broadcastRepository.setProgressMessage(
          deps.db,
          broadcast.id,
          message.chat.id,
          message.message_id,
        );
        if (saved) broadcast = saved;
      } catch (error) {
        log.warn({ errorCode: errorCodeOf(error) }, "broadcast progress edit failed");
      }
    }

    async function saveProgress() {
      const saved = await broadcastRepository.saveProgress(deps.db, broadcast.id, {
        cursorUserId: cursor,
        sent: counters.sent,
        failed: counters.failed,
        blocked: counters.blocked,
        unreachable: counters.unreachable,
      });
      if (saved) broadcast = saved;
    }

    async function finalizeCancelled(): Promise<void> {
      await saveProgress();
      const counts = await broadcastDeliveryRepository.countByStatus(deps.db, broadcast.id);
      await editProgress(
        botHandle,
        broadcast,
        deps.i18n.t(locale, "audience-broadcast-cancelled", {
          number: broadcast.number,
          sent: counts.sent,
        }),
        undefined,
        log,
      );
      log.info("broadcast cancelled");
    }

    async function statusIsCancelled(): Promise<boolean> {
      const fresh = await broadcastRepository.getById(deps.db, broadcast.id);
      return fresh?.status === "cancelled";
    }

    async function acquireFor(userId: number): Promise<void> {
      for (;;) {
        const decision = await deps.rateLimiter.acquire(broadcast.botId, userId, "private");
        if (decision.ok) return;
        if (decision.waitMs <= INLINE_WAIT_MAX_MS) {
          log.debug({ waitMs: decision.waitMs }, "broadcast throttled");
          await sleep(decision.waitMs);
          continue;
        }
        await saveProgress();
        await broadcastDeliveryRepository.release(deps.db, broadcast.id, userId);
        log.warn({ waitMs: decision.waitMs }, "broadcast deferred");
        await deferJob(job, token, decision.waitMs);
      }
    }

    const sendPlan = deps.posts.contentToSendPlan(broadcast.content, {});
    let lastPercentStep = percentOf(processed, total);
    lastPercentStep -= lastPercentStep % 10;
    let lastEditAt = clock.nowMs();
    let page = 0;
    let checkedUsers = 0;

    for (;;) {
      const users = await subscriberRepository.listAudiencePage(
        deps.db,
        broadcast.tenantId,
        broadcast.channelIds,
        cursor,
        BROADCAST_PAGE_SIZE,
      );
      if (users.length === 0) break;
      page += 1;
      log.debug({ page, size: users.length, cursor }, "broadcast page");

      for (const userId of users) {
        checkedUsers += 1;
        if (checkedUsers % CANCEL_CHECK_EVERY === 0 && (await statusIsCancelled())) {
          await finalizeCancelled();
          return;
        }

        const claimed = await broadcastDeliveryRepository.claim(
          deps.db,
          broadcast.tenantId,
          broadcast.id,
          userId,
        );
        if (!claimed) {
          cursor = userId;
          continue;
        }

        await acquireFor(userId);
        try {
          await deps.posts.executeSendPlan(botHandle.api, userId, sendPlan);
          await broadcastDeliveryRepository.finish(deps.db, broadcast.id, userId, "sent", null);
          await subscriberRepository.markDmSucceeded(
            deps.db,
            broadcast.tenantId,
            broadcast.channelIds,
            userId,
          );
          counters.sent += 1;
          processed += 1;
          cursor = userId;
        } catch (error) {
          const failure = sendErrorClass(error);
          if (failure === "rate_limited") {
            await saveProgress();
            await broadcastDeliveryRepository.release(deps.db, broadcast.id, userId);
            const waitMs = retryAfterMs(error);
            log.warn({ waitMs }, "broadcast deferred");
            await deferJob(job, token, waitMs);
          }
          if (failure === "retry") {
            await saveProgress();
            await broadcastDeliveryRepository.release(deps.db, broadcast.id, userId);
            throw error;
          }
          if (failure === "blocked") {
            await broadcastDeliveryRepository.finish(
              deps.db,
              broadcast.id,
              userId,
              "blocked",
              null,
            );
            await deps.subscribers.markBlockedByUser(
              broadcast.tenantId,
              broadcast.botId,
              userId,
              true,
            );
            counters.blocked += 1;
          } else if (failure === "unreachable") {
            await broadcastDeliveryRepository.finish(
              deps.db,
              broadcast.id,
              userId,
              "unreachable",
              null,
            );
            await subscriberRepository.markUnreachable(
              deps.db,
              broadcast.tenantId,
              broadcast.channelIds,
              userId,
            );
            counters.unreachable += 1;
          } else {
            const telegram = telegramError(error);
            await broadcastDeliveryRepository.finish(
              deps.db,
              broadcast.id,
              userId,
              "failed",
              telegram ? descriptionSlug(telegram.description) : "send-failed",
            );
            counters.failed += 1;
          }
          processed += 1;
          cursor = userId;
        }
      }

      await saveProgress();
      const now = clock.nowMs();
      const decision = shouldEditProgress({
        total,
        processed,
        lastPercentStep,
        lastEditAt,
        now,
      });
      if (decision.edit) {
        lastPercentStep = decision.percentStep;
        lastEditAt = now;
        await editProgress(
          botHandle,
          broadcast,
          progressText(deps.i18n, locale, broadcast.number, processed, total),
          progressKeyboard(deps.i18n, locale, broadcast.number),
          log,
        );
      }
    }

    const finalCounts = await broadcastDeliveryRepository.countByStatus(deps.db, broadcast.id);
    const finishedAt = clock.now();
    const finished = await broadcastRepository.transition(
      deps.db,
      broadcast.tenantId,
      broadcast.id,
      ["sending"],
      "done",
      {
        finishedAt,
        sent: finalCounts.sent,
        failed: finalCounts.failed,
        blocked: finalCounts.blocked,
        unreachable: finalCounts.unreachable,
        cursorUserId: cursor,
      },
    );
    if (!finished) {
      if (await statusIsCancelled()) await finalizeCancelled();
      else log.debug({ from: "sending", to: "done" }, "broadcast transition skipped");
      return;
    }
    const startedAt = finished.startedAt ?? finished.createdAt;
    const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    await editProgress(
      handle,
      finished,
      deps.i18n.t(locale, "audience-broadcast-report", {
        number: finished.number,
        duration: formatDurationMs(durationMs),
        sent: finalCounts.sent,
        blocked: finalCounts.blocked,
        unreachable: finalCounts.unreachable,
        failed: finalCounts.failed,
        unknown: finalCounts.pending,
      }),
      undefined,
      log,
    );
    log.info(
      {
        sent: finalCounts.sent,
        failed: finalCounts.failed,
        blocked: finalCounts.blocked,
        unreachable: finalCounts.unreachable,
        durationMs,
      },
      "broadcast finished",
    );
  }
}
