import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { DateTime } from "luxon";

import type { AppConfig } from "../../../infrastructure/config/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  type JobRegistration,
  type QueueName,
  type SchedulerRegistration,
} from "../../../infrastructure/queue/index.js";
import { DAY_MS, MINUTE_MS, systemClock, type Clock } from "../../../shared/index.js";
import type { PostsModule } from "../../posts/index.js";
import { evaluateBacklog, type BacklogState } from "../models/alert-rules.js";
import type { AdminStatsService, InstanceStats } from "../services/admin-stats-service.js";
import type { AlertService } from "../services/alert-service.js";
import type { FailureAggregator } from "../services/failure-aggregator.js";

export const ALERT_FLUSH_JOB = "alert-flush";
export const QUEUE_WATCH_JOB = "queue-watch";
export const ALERT_DIGEST_JOB = "alert-digest";

const QUEUE_WATCH_PREFIX = "admin:qwatch:";
const ALERT_LOG_KEY = "admin:alerts:log";
const PUBLISH_LAG_GRACE_MS = 2 * MINUTE_MS;

export interface MonitoringJobsDeps {
  readonly alerts: AlertService;
  readonly failures: FailureAggregator;
  readonly stats: AdminStatsService;
  readonly posts: PostsModule;
  readonly queues: Readonly<Record<QueueName, Queue>>;
  readonly redis: Redis;
  readonly config: Pick<AppConfig, "defaultTimezone" | "defaultLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

interface AlertLogEntry {
  readonly at: string;
  readonly kind: string;
}

function backlogKey(queue: QueueName): string {
  return `${QUEUE_WATCH_PREFIX}${queue}`;
}

function parseBacklogState(row: Record<string, string>): BacklogState {
  const rawSince = row.since ?? "";
  const since = rawSince === "" ? null : Number(rawSince);
  return {
    since: since !== null && Number.isFinite(since) ? since : null,
    alerted: row.alerted === "1",
  };
}

function statsText(i18n: I18n, locale: Locale, stats: InstanceStats): string {
  const queueLines = Object.entries(stats.queues)
    .map(
      ([name, counts]) =>
        `${name}: ${counts.wait} / ${counts.active} / ${counts.delayed} / ${counts.failed}`,
    )
    .join("\n");
  return i18n.t(locale, "admin-stats", {
    tenantsActive: stats.tenants.active,
    tenantsDisabled: stats.tenants.disabled,
    botsActive: stats.bots.active,
    botsError: stats.bots.error,
    botsRevoked: stats.bots.revoked,
    botsDisabled: stats.bots.disabled,
    channelsActive: stats.channelsActive,
    postsScheduled: stats.postsScheduled,
    postsPublishedToday: stats.postsPublishedToday,
    failedJobs: stats.failedJobs24hCapped ? `≥${stats.failedJobs24h}` : stats.failedJobs24h,
    queueLines,
  });
}

function parseAlertLogEntry(raw: string): AlertLogEntry | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (typeof record.at !== "string" || typeof record.kind !== "string") return null;
    return { at: record.at, kind: record.kind };
  } catch {
    return null;
  }
}

/** Maintenance jobs that turn Redis counters and queue state into Telegram alerts. */
export function createMonitoringJobs(deps: MonitoringJobsDeps): {
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
} {
  const logger = deps.logger.child({ component: "monitoring" });
  const clock = deps.clock ?? systemClock;

  async function flushFailures(): Promise<void> {
    const aggregates = await deps.failures.drain();
    for (const aggregate of aggregates) {
      await deps.alerts.raise({
        kind: "job_failed",
        key: `${aggregate.queue}|${aggregate.jobName}|${aggregate.reason}`,
        severity: "critical",
        params: {
          queue: aggregate.queue,
          jobName: aggregate.jobName,
          reason: aggregate.reason,
          count: aggregate.count,
          sampleJobIds: aggregate.sampleJobIds.join(", "),
        },
      });
    }
  }

  async function readBacklogState(queue: QueueName): Promise<BacklogState> {
    return parseBacklogState(await deps.redis.hgetall(backlogKey(queue)));
  }

  async function writeBacklogState(queue: QueueName, state: BacklogState): Promise<void> {
    await deps.redis.hset(backlogKey(queue), {
      since: state.since === null ? "" : String(state.since),
      alerted: state.alerted ? "1" : "0",
    });
  }

  async function watchQueue(queue: QueueName, nowMs: number): Promise<void> {
    const counts = await deps.queues[queue].getJobCounts("wait", "prioritized");
    const waiting = (counts.wait ?? 0) + (counts.prioritized ?? 0);
    const evaluation = evaluateBacklog(await readBacklogState(queue), waiting, nowMs);
    await writeBacklogState(queue, evaluation.state);
    logger.debug({ queue, waiting, action: evaluation.action }, "queue watch");

    if (evaluation.action === "alert") {
      await deps.alerts.raise({
        kind: "queue_backlog",
        key: queue,
        severity: "warning",
        params: { queue, waiting },
      });
      return;
    }
    if (evaluation.action === "resolve") {
      await deps.alerts.raise({
        kind: "queue_backlog_resolved",
        key: queue,
        severity: "info",
        params: { queue, waiting },
      });
    }
  }

  async function watchQueues(): Promise<void> {
    const nowMs = clock.nowMs();
    for (const queue of Object.values(QUEUE_NAMES)) {
      await watchQueue(queue, nowMs);
    }

    const overdue = await deps.posts.instanceQueries.findOverdueScheduled(
      new Date(nowMs - PUBLISH_LAG_GRACE_MS),
    );
    if (overdue.count === 0) return;
    const lagMs = overdue.oldestPublishAt ? nowMs - overdue.oldestPublishAt.getTime() : 0;
    await deps.alerts.raise({
      kind: "publish_lag",
      key: "publish",
      severity: "critical",
      params: {
        count: overdue.count,
        lagMinutes: Math.max(1, Math.floor(lagMs / MINUTE_MS)),
      },
    });
  }

  async function digest(): Promise<void> {
    const now = clock.now();
    const cutoffMs = now.getTime() - DAY_MS;
    const [stats, rawEntries] = await Promise.all([
      deps.stats.getInstanceStats(now),
      deps.redis.lrange(ALERT_LOG_KEY, 0, 499),
    ]);
    const grouped = new Map<string, number>();
    let alertsTotal = 0;
    for (const raw of rawEntries) {
      const entry = parseAlertLogEntry(raw);
      if (!entry) continue;
      const at = new Date(entry.at).getTime();
      if (!Number.isFinite(at) || at < cutoffMs) continue;
      alertsTotal += 1;
      grouped.set(entry.kind, (grouped.get(entry.kind) ?? 0) + 1);
    }
    const alertLines =
      alertsTotal === 0
        ? deps.i18n.t(deps.config.defaultLocale, "alert-digest-quiet")
        : [...grouped.entries()].map(([kind, count]) => `${kind}: ${count}`).join("\n");
    const day =
      DateTime.fromJSDate(now, { zone: deps.config.defaultTimezone }).toISODate() ?? "unknown";

    await deps.alerts.raise({
      kind: "daily_digest",
      key: day,
      severity: "info",
      params: {
        stats: statsText(deps.i18n, deps.config.defaultLocale, stats),
        alertsTotal,
        alertLines,
      },
    });
  }

  return {
    jobs: [
      { queue: QUEUE_NAMES.maintenance, name: ALERT_FLUSH_JOB, handle: () => flushFailures() },
      { queue: QUEUE_NAMES.maintenance, name: QUEUE_WATCH_JOB, handle: () => watchQueues() },
      { queue: QUEUE_NAMES.maintenance, name: ALERT_DIGEST_JOB, handle: () => digest() },
    ],
    schedulers: [
      {
        queue: QUEUE_NAMES.maintenance,
        schedulerId: "maintenance-alert-flush",
        repeat: { everyMs: 300_000 },
        jobName: ALERT_FLUSH_JOB,
      },
      {
        queue: QUEUE_NAMES.maintenance,
        schedulerId: "maintenance-queue-watch",
        repeat: { everyMs: 60_000 },
        jobName: QUEUE_WATCH_JOB,
      },
      {
        queue: QUEUE_NAMES.maintenance,
        schedulerId: "maintenance-alert-digest",
        repeat: { pattern: "0 9 * * *", tz: deps.config.defaultTimezone },
        jobName: ALERT_DIGEST_JOB,
      },
    ],
  };
}
