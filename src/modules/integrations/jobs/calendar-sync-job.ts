import type { Job, Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { Database } from "../../../infrastructure/db/index.js";
import type { CalendarClient, CalendarError } from "../../../infrastructure/google/index.js";
import { isLocale, type I18n } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import { scheduleJob, type JobRegistration } from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import {
  buildCalendarEvent,
  calendarEventId,
  planCalendarSync,
} from "../models/calendar-events.js";
import { feedWindow } from "../models/schedule-window.js";
import { calendarLinkRepository } from "../repositories/calendar-link-repository.js";
import type { CalendarLinkRow } from "../schema.js";
import {
  CALENDAR_NIGHTLY_JOB,
  CALENDAR_SYNC_LINK_JOB,
  CALENDAR_SYNC_POST_JOB,
  CALENDAR_NIGHTLY_SPACING_MS,
  calendarLinkJobId,
  calendarNotifiedKey,
  type CalendarSyncLinkJobData,
  type CalendarSyncPostJobData,
} from "../services/calendar-sync-service.js";

export interface CalendarSyncJobDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly integrationsQueue: Queue;
  readonly calendarClient: CalendarClient | undefined;
  readonly posts: Pick<PostsApi, "getPostSummary" | "listScheduleForFeed">;
  readonly channels: Pick<ChannelsApi, "getChannel" | "notifyUsers">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

const GOOGLE_CALENDAR_RATE_KEY = "integrations:gcal:api-bucket";
const GOOGLE_CALENDAR_RATE_PER_SECOND = 5;
const ACQUIRE_LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local values = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(values[1])
local ts = tonumber(values[2])
if tokens == nil or ts == nil then
  tokens = capacity
else
  tokens = math.min(capacity, tokens + math.max(0, now - ts) * rate)
end
if tokens < 1 then
  redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
  redis.call('PEXPIRE', KEYS[1], 10000)
  return math.ceil((1 - tokens) / rate)
end
tokens = tokens - 1
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], 10000)
return 0
`;

function tenantOf(link: CalendarLinkRow): TenantContext {
  return { tenantId: link.tenantId, botId: link.botId, actorTelegramId: 0, role: "owner" };
}

function eventTitle(i18n: I18n, locale: string): string {
  const resolved = isLocale(locale) ? locale : i18n.defaultLocale;
  return i18n.t(resolved, "integrations-gcal-event-title");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Instance-wide token bucket: five Google Calendar API calls per second across workers. */
async function acquireCalendarCalls(redis: Redis, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    for (;;) {
      const waitMs = Number(
        await redis.eval(
          ACQUIRE_LUA,
          1,
          GOOGLE_CALENDAR_RATE_KEY,
          GOOGLE_CALENDAR_RATE_PER_SECOND,
          GOOGLE_CALENDAR_RATE_PER_SECOND / 1000,
        ),
      );
      if (waitMs <= 0) break;
      await sleep(waitMs);
    }
  }
}

function postTime(post: {
  readonly status: string;
  readonly publishAt: Date | null;
  readonly publishedAt: Date | null;
}): Date | null {
  if (post.status === "published") return post.publishedAt ?? post.publishAt;
  return post.publishAt;
}

function inWindow(at: Date, window: { from: Date; to: Date }): boolean {
  return at.getTime() >= window.from.getTime() && at.getTime() < window.to.getTime();
}

function isAccessError(error: unknown): error is CalendarError {
  return (
    error instanceof Error &&
    error.name === "CalendarError" &&
    "code" in error &&
    (error.code === "gcal_forbidden" || error.code === "gcal_not_found")
  );
}

async function noticeAccessFailure(
  deps: CalendarSyncJobDeps,
  link: CalendarLinkRow,
  code: CalendarError["code"],
  at: Date,
  log: Logger,
): Promise<void> {
  await calendarLinkRepository.markError(deps.db, link.id, code, at);
  const first = await deps.redis.set(calendarNotifiedKey(link.id), "1", "EX", 86_400, "NX");
  if (first !== "OK") return;
  await deps.channels.notifyUsers(link.botId, [link.createdBy], "integrations-gcal-sync-failed", {
    title: link.calendarSummary,
  });
  log.debug({ tenantId: link.tenantId, linkId: link.id }, "calendar access notice sent");
}

async function runWithAccessHandling<T>(
  deps: CalendarSyncJobDeps,
  link: CalendarLinkRow,
  log: Logger,
  at: Date,
  run: () => Promise<T>,
): Promise<T | { failed: CalendarError["code"]; retry: false }> {
  try {
    return await run();
  } catch (error) {
    if (!isAccessError(error)) throw error;
    await noticeAccessFailure(deps, link, error.code, at, log);
    log.warn(
      { tenantId: link.tenantId, linkId: link.id, code: error.code },
      "calendar sync failed",
    );
    return { failed: error.code, retry: false };
  }
}

/** `integrations/calendar-sync-post`: upserts or removes the one event belonging to a post. */
export function calendarSyncPostJob(deps: CalendarSyncJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: CALENDAR_SYNC_POST_JOB });
  const clock = deps.clock ?? systemClock;

  async function process(job: Job<CalendarSyncPostJobData>): Promise<Record<string, unknown>> {
    const { linkId, postId } = job.data;
    const log = childLogger(baseLog, { jobId: job.id ?? "", linkId, postId });
    const client = deps.calendarClient;
    if (!client) {
      log.info("calendar post sync skipped: disabled");
      return { skipped: "disabled" };
    }
    const link = await calendarLinkRepository.findByIdForJob(deps.db, linkId);
    if (!link) {
      log.info("calendar post sync skipped: link deleted");
      return { skipped: "link_deleted" };
    }
    const scopedLog = childLogger(log, { tenantId: link.tenantId, botId: link.botId });

    return runWithAccessHandling(deps, link, scopedLog, clock.now(), async () => {
      const post = await deps.posts.getPostSummary(link.tenantId, postId);
      const channel = await deps.channels.getChannel(tenantOf(link), link.channelId);
      const at = post ? postTime(post) : null;
      const window = feedWindow(clock.now());
      const active =
        post !== null &&
        at !== null &&
        ["scheduled", "publishing", "published"].includes(post.status) &&
        post.channelId === link.channelId &&
        channel !== null &&
        inWindow(at, window);
      const eventId = calendarEventId(postId);

      if (active && post && at && channel) {
        await acquireCalendarCalls(deps.redis, 2);
        await client.upsertEvent(
          link.calendarId,
          eventId,
          buildCalendarEvent({
            at,
            timeZone: channel.timezone,
            title: eventTitle(deps.i18n, link.locale),
          }),
        );
        scopedLog.debug({ postId }, "calendar event upserted");
      } else {
        await acquireCalendarCalls(deps.redis, 1);
        await client.deleteEvent(link.calendarId, eventId);
        scopedLog.debug({ postId }, "calendar event deleted");
      }
      await calendarLinkRepository.markSynced(deps.db, link.id, clock.now());
      return { synced: true, action: active ? "upsert" : "delete" };
    });
  }

  return {
    queue: "integrations",
    name: CALENDAR_SYNC_POST_JOB,
    handle: (job) => process(job as Job<CalendarSyncPostJobData>),
  };
}

/** `integrations/calendar-sync-link`: rewrites bot-owned events of one linked calendar. */
export function calendarSyncLinkJob(deps: CalendarSyncJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: CALENDAR_SYNC_LINK_JOB });
  const clock = deps.clock ?? systemClock;

  async function process(job: Job<CalendarSyncLinkJobData>): Promise<Record<string, unknown>> {
    const { linkId } = job.data;
    const started = Date.now();
    const log = childLogger(baseLog, { jobId: job.id ?? "", linkId });
    const client = deps.calendarClient;
    if (!client) {
      log.info("calendar link sync skipped: disabled");
      return { skipped: "disabled" };
    }
    const link = await calendarLinkRepository.findByIdForJob(deps.db, linkId);
    if (!link) {
      log.info("calendar link sync skipped: link deleted");
      return { skipped: "link_deleted" };
    }
    const scopedLog = childLogger(log, { tenantId: link.tenantId, botId: link.botId });

    return runWithAccessHandling(deps, link, scopedLog, clock.now(), async () => {
      const window = feedWindow(clock.now());
      const posts = await deps.posts.listScheduleForFeed(
        link.tenantId,
        [link.channelId],
        window.from,
        window.to,
      );
      await acquireCalendarCalls(deps.redis, 1);
      const existing = await client.listOwnEvents(link.calendarId, {
        timeMin: window.from,
        timeMax: window.to,
      });
      const plan = planCalendarSync(posts, existing);
      const channel = await deps.channels.getChannel(tenantOf(link), link.channelId);
      const timeZone = channel?.timezone ?? "UTC";
      const title = eventTitle(deps.i18n, link.locale);

      for (const post of plan.upserts) {
        await acquireCalendarCalls(deps.redis, 2);
        await client.upsertEvent(
          link.calendarId,
          calendarEventId(post.postId),
          buildCalendarEvent({ at: post.at, timeZone, title }),
        );
        scopedLog.debug({ postId: post.postId }, "calendar event upserted");
      }
      for (const eventId of plan.deletes) {
        await acquireCalendarCalls(deps.redis, 1);
        await client.deleteEvent(link.calendarId, eventId);
        scopedLog.debug({ eventId }, "calendar orphan event deleted");
      }

      await calendarLinkRepository.markSynced(deps.db, link.id, clock.now());
      const durationMs = Date.now() - started;
      scopedLog.info(
        { upserts: plan.upserts.length, deletes: plan.deletes.length, durationMs },
        "calendar link synced",
      );
      return { synced: true, upserts: plan.upserts.length, deletes: plan.deletes.length };
    });
  }

  return {
    queue: "integrations",
    name: CALENDAR_SYNC_LINK_JOB,
    handle: (job) => process(job as Job<CalendarSyncLinkJobData>),
  };
}

/** `integrations/calendar-nightly`: full-reconcile fan-out, spaced to avoid a Google rate spike. */
export function calendarNightlyJob(deps: CalendarSyncJobDeps): JobRegistration {
  return {
    queue: "integrations",
    name: CALENDAR_NIGHTLY_JOB,
    async handle() {
      if (!deps.calendarClient) {
        deps.logger.info("calendar nightly sync skipped: disabled");
        return { skipped: "disabled" };
      }
      const links = await calendarLinkRepository.listAll(deps.db);
      for (const [index, link] of links.entries()) {
        await scheduleJob(
          deps.integrationsQueue,
          CALENDAR_SYNC_LINK_JOB,
          { linkId: link.id } satisfies CalendarSyncLinkJobData,
          {
            jobId: calendarLinkJobId(link.id),
            delayMs: index * CALENDAR_NIGHTLY_SPACING_MS,
            attempts: 5,
            backoff: { type: "exponential", delay: 2_000 },
          },
        );
      }
      deps.logger.info({ links: links.length }, "calendar nightly sync enqueued");
      return { links: links.length };
    },
  };
}
