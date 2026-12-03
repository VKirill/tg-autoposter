import type { Job } from "bullmq";
import { GrammyError, HttpError, type Api } from "grammy";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  deferJob,
  type BotRateLimiter,
  type JobRegistration,
} from "../../../infrastructure/queue/index.js";
import { describeTelegramError, type BotRegistry } from "../../../infrastructure/telegram/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { TenantsModule } from "../../tenants/index.js";
import { shouldEditProgress } from "../models/announcement-progress.js";
import type { AnnouncementRepository } from "../repositories/announcement-repository.js";
import type { AnnouncementJobData } from "../services/announcement-service.js";
import type { AnnouncementRow } from "../schema.js";

export const ANNOUNCEMENT_SEND_JOB = "announcement-send";

export interface AnnouncementJobDeps {
  readonly repo: AnnouncementRepository;
  readonly tenants: TenantsModule;
  readonly registry: BotRegistry;
  readonly rateLimiter: BotRateLimiter;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function deliveryFailure(error: GrammyError): { status: "blocked" | "failed"; code: string } {
  if (error.error_code === 403) return { status: "blocked", code: "blocked" };
  if (error.error_code === 400 && error.description.toLowerCase().includes("chat not found")) {
    return { status: "failed", code: "chat_not_found" };
  }
  return { status: "failed", code: `tg_${error.error_code}` };
}

/** Sends one announcement copy to every active tenant owner, at most once per owner. */
export function createAnnouncementJob(deps: AnnouncementJobDeps): JobRegistration {
  const clock = deps.clock ?? systemClock;

  async function primaryApi(): Promise<{ api: Api; botId: string }> {
    const primary = await deps.tenants.instance.getPrimaryBot();
    if (!primary) throw new Error("primary bot unavailable for announcement");
    const bot = await deps.registry.require(primary.id);
    return { api: bot.api, botId: primary.id };
  }

  async function editProgress(
    api: Api,
    ann: AnnouncementRow,
    locale: Locale,
    key: "admin-ann-progress" | "admin-ann-done" | "admin-ann-cancelled",
    done: number,
    log: Logger,
  ): Promise<void> {
    if (!ann.progressMessageId) return;
    try {
      await api.editMessageText(
        ann.progressChatId,
        ann.progressMessageId,
        deps.i18n.t(locale, key, {
          done,
          total: ann.total,
          sent: ann.sent,
          blocked: ann.blocked,
          failed: ann.failed,
        }),
      );
    } catch (error) {
      log.debug(
        { announcementId: ann.id, telegram: describeTelegramError(error) },
        "announcement progress not edited",
      );
    }
  }

  return {
    queue: "notifications",
    name: ANNOUNCEMENT_SEND_JOB,
    async handle(job: Job, token: string | undefined) {
      const data = job.data as AnnouncementJobData;
      const announcementId = data.announcementId;
      const log = childLogger(deps.logger, { announcementId, jobId: job.id ?? "" });
      const initial = await deps.repo.get(announcementId);
      if (!initial || initial.status !== "sending") return { skipped: true };
      const { api, botId } = await primaryApi();
      const locale = await deps.tenants.getUserLocale(initial.createdBy);
      const startedAt = initial.startedAt ?? clock.now();
      let lastEditAt = clock.nowMs();
      let lastPercent = 0;

      async function progressEdit(ann: AnnouncementRow, force = false): Promise<void> {
        const done = await deps.repo.countDeliveries(announcementId);
        const now = clock.nowMs();
        if (
          force ||
          shouldEditProgress({ lastEditAt, lastPercent }, { now, done, total: ann.total })
        ) {
          await editProgress(api, ann, locale, "admin-ann-progress", done, log);
          lastEditAt = now;
          lastPercent = ann.total > 0 ? Math.floor((done * 100) / ann.total) : 100;
        }
      }

      async function finish(ann: AnnouncementRow): Promise<{ done: true }> {
        await deps.repo.finish(announcementId);
        const fresh = (await deps.repo.get(announcementId)) ?? ann;
        await editProgress(api, fresh, locale, "admin-ann-done", fresh.total, log);
        log.info(
          {
            announcementId,
            sent: fresh.sent,
            failed: fresh.failed,
            blocked: fresh.blocked,
            durationMs: clock.nowMs() - startedAt.getTime(),
          },
          "announcement finished",
        );
        return { done: true };
      }

      let cursor = initial.cursorUserId;
      for (;;) {
        const ids = await deps.tenants.instanceQueries.listOwnerIdsAfter(cursor, 200);
        if (ids.length === 0) return finish((await deps.repo.get(announcementId)) ?? initial);

        let lastDone = cursor;
        for (const [index, userId] of ids.entries()) {
          if (index % 20 === 0) {
            const status = await deps.repo.status(announcementId);
            if (status === "cancelled") {
              const fresh = (await deps.repo.get(announcementId)) ?? initial;
              await editProgress(api, fresh, locale, "admin-ann-cancelled", fresh.sent, log);
              log.info({ announcementId, sent: fresh.sent }, "announcement cancelled");
              return { cancelled: true };
            }
          }

          const limited = await deps.rateLimiter.acquire(botId, userId, "private");
          if (!limited.ok) {
            await deps.repo.saveCursor(announcementId, lastDone);
            return await deferJob(job, token, limited.waitMs);
          }

          const inserted = await deps.repo.insertPendingDelivery(announcementId, userId);
          if (!inserted) {
            lastDone = userId;
            continue;
          }

          try {
            await api.copyMessage(userId, initial.sourceChatId, initial.sourceMessageId);
            await deps.repo.finishDelivery(announcementId, userId, "sent", null);
            log.debug({ announcementId, telegramUserId: userId }, "announcement delivered");
          } catch (error) {
            if (error instanceof HttpError) {
              await deps.repo.saveCursor(announcementId, lastDone);
              throw error;
            }
            if (!(error instanceof GrammyError)) throw error;
            const failure = deliveryFailure(error);
            await deps.repo.finishDelivery(announcementId, userId, failure.status, failure.code);
            log.warn(
              { announcementId, telegramUserId: userId, errorCode: failure.code },
              "announcement delivery failed",
            );
          }

          lastDone = userId;
          const fresh = await deps.repo.get(announcementId);
          if (fresh) await progressEdit(fresh);
        }

        await deps.repo.saveCursor(announcementId, lastDone);
        cursor = lastDone;
      }
    },
  };
}
