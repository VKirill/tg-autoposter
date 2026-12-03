import type { Job, Queue } from "bullmq";
import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type {
  JobRegistration,
  SchedulerRegistration,
} from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import { reportSubscriptionsRepository } from "../repositories/report-subscriptions-repository.js";
import {
  DAILY_SUMMARY_JOB,
  DAILY_SUMMARY_KIND,
  DAILY_SUMMARY_USER_JOB,
} from "../services/daily-summary-service.js";

const PAGE_SIZE = 500;

export interface DailySummaryUserJobData {
  readonly subscriptionId: string;
}

/** `maintenance-daily-summary`: every day at 09:00 in the instance default time zone. */
export function dailySummaryScheduler(defaultTimezone: string): SchedulerRegistration {
  return {
    queue: "maintenance",
    schedulerId: "maintenance-daily-summary",
    repeat: { pattern: "0 9 * * *", tz: defaultTimezone },
    jobName: DAILY_SUMMARY_JOB,
  };
}

export interface DailySummaryFanoutDeps {
  readonly db: Database;
  readonly notificationsQueue: Queue;
  readonly logger: Logger;
  readonly defaultTimezone: string;
  readonly clock?: Clock;
}

/** Fans enabled subscriptions out to deduplicated per-user notification jobs. */
export function createDailySummaryFanout(deps: DailySummaryFanoutDeps): JobRegistration {
  const log = deps.logger.child({ component: "daily-summary-fanout" });
  const clock = deps.clock ?? systemClock;
  return {
    queue: "maintenance",
    name: DAILY_SUMMARY_JOB,
    async handle() {
      const stamp = DateTime.fromJSDate(clock.now(), { zone: "utc" })
        .setZone(deps.defaultTimezone)
        .toFormat("yyyyMMdd");
      let afterId: string | null = null;
      let enqueued = 0;
      for (;;) {
        const page = await reportSubscriptionsRepository.listEnabledPage(
          deps.db,
          DAILY_SUMMARY_KIND,
          afterId,
          PAGE_SIZE,
        );
        for (const subscription of page) {
          const data: DailySummaryUserJobData = { subscriptionId: subscription.id };
          await deps.notificationsQueue.add(DAILY_SUMMARY_USER_JOB, data, {
            jobId: `daily-summary-${subscription.id}-${stamp}`,
          });
          enqueued += 1;
        }
        const last = page.at(-1);
        if (!last || page.length < PAGE_SIZE) break;
        afterId = last.id;
      }
      log.info({ enqueued }, "daily summary jobs enqueued");
      return { enqueued };
    },
  };
}

export interface DailySummaryUserJobDeps {
  readonly sendForSubscription: (subscriptionId: string) => Promise<unknown>;
}

/** Thin worker adapter around the summary service. */
export function createDailySummaryUserJob(deps: DailySummaryUserJobDeps): JobRegistration {
  return {
    queue: "notifications",
    name: DAILY_SUMMARY_USER_JOB,
    async handle(job: Job) {
      const data = job.data as DailySummaryUserJobData;
      return { status: await deps.sendForSubscription(data.subscriptionId) };
    },
  };
}
