import type { Job, Queue } from "bullmq";
import { GrammyError } from "grammy";
import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  deferJob,
  type BotRateLimiter,
  type JobRegistration,
  type SchedulerRegistration,
} from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { BotApiProvider, ChannelsApi } from "../../channels/index.js";
import { snapshotsRepository } from "../repositories/snapshots-repository.js";

export const MEMBER_SNAPSHOTS_JOB = "member-snapshots";
export const MEMBER_SNAPSHOT_JOB = "member-snapshot";

const PAGE_SIZE = 500;

export interface MemberSnapshotJobData {
  readonly tenantId: string;
  readonly channelId: string;
}

/** `maintenance-member-snapshots` every 6 hours at minute 15 UTC. */
export function memberSnapshotsScheduler(): SchedulerRegistration {
  return {
    queue: "maintenance",
    schedulerId: "maintenance-member-snapshots",
    repeat: { pattern: "15 */6 * * *", tz: "UTC" },
    jobName: MEMBER_SNAPSHOTS_JOB,
  };
}

export interface MemberSnapshotsFanoutDeps {
  readonly channels: Pick<ChannelsApi, "listActiveChannelsPage">;
  readonly statsQueue: Queue;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function hourStamp(now: Date): string {
  return DateTime.fromJSDate(now, { zone: "utc" }).toFormat("yyyyMMddHH");
}

/**
 * Fan-out on the maintenance queue: pages every active channel of every tenant
 * and enqueues one deduplicated `member-snapshot` job per channel and hour.
 */
export function createMemberSnapshotsFanout(deps: MemberSnapshotsFanoutDeps): JobRegistration {
  const log = deps.logger.child({ component: "member-snapshots" });
  const clock = deps.clock ?? systemClock;
  return {
    queue: "maintenance",
    name: MEMBER_SNAPSHOTS_JOB,
    async handle() {
      const stamp = hourStamp(clock.now());
      let afterId: string | null = null;
      let enqueued = 0;
      for (;;) {
        const page = await deps.channels.listActiveChannelsPage(afterId, PAGE_SIZE);
        for (const channel of page) {
          await deps.statsQueue.add(
            MEMBER_SNAPSHOT_JOB,
            { tenantId: channel.tenantId, channelId: channel.id },
            { jobId: `member-snapshot-${channel.id}-${stamp}` },
          );
          enqueued += 1;
        }
        const last = page.at(-1);
        if (!last || page.length < PAGE_SIZE) break;
        afterId = last.id;
      }
      log.info({ enqueued }, "member snapshots enqueued");
      return { enqueued };
    },
  };
}

export interface MemberSnapshotJobDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "getChannel">;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  readonly logger: Logger;
  readonly clock?: Clock;
}

/**
 * `stats/member-snapshot`: one member count per channel. 400/403 means the bot
 * lost the chat, so the snapshot is skipped; transient errors retry through BullMQ.
 */
export function createMemberSnapshotJob(deps: MemberSnapshotJobDeps): JobRegistration {
  const log = deps.logger.child({ component: "member-snapshot" });
  const clock = deps.clock ?? systemClock;
  return {
    queue: "stats",
    name: MEMBER_SNAPSHOT_JOB,
    async handle(job: Job, token) {
      const data = job.data as MemberSnapshotJobData;
      const channel = await deps.channels.getChannel({ tenantId: data.tenantId }, data.channelId);
      if (!channel || !channel.isActive) {
        log.debug({ channelId: data.channelId }, "member snapshot skipped: channel inactive");
        return { status: "skipped" };
      }
      const decision = await deps.rateLimiter.acquire(
        channel.botId,
        channel.telegramChatId,
        "channel",
      );
      if (!decision.ok) {
        return await deferJob(job, token, decision.waitMs);
      }
      const handle = await deps.getBotApi(channel.botId);
      if (!handle) {
        log.warn({ channelId: channel.id, code: "bot_unavailable" }, "member snapshot skipped");
        return { status: "skipped" };
      }
      try {
        const membersCount = await handle.api.getChatMemberCount(channel.telegramChatId);
        const date = DateTime.fromJSDate(clock.now(), { zone: "utc" })
          .setZone(channel.timezone)
          .toISODate();
        if (date === null) throw new Error(`invalid channel timezone ${channel.timezone}`);
        await snapshotsRepository.upsert(deps.db, {
          tenantId: data.tenantId,
          channelId: channel.id,
          date,
          membersCount,
          capturedAt: clock.now(),
        });
        log.debug({ channelId: channel.id, date }, "member snapshot saved");
        return { status: "saved" };
      } catch (error) {
        if (
          error instanceof GrammyError &&
          ((error.error_code === 400 && error.description.includes("chat not found")) ||
            error.error_code === 403)
        ) {
          log.warn({ channelId: channel.id, code: error.error_code }, "member snapshot skipped");
          return { status: "skipped" };
        }
        throw error;
      }
    },
  };
}
