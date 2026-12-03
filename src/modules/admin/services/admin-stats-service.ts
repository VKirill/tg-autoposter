import type { Queue } from "bullmq";
import { DateTime } from "luxon";

import type { AppConfig } from "../../../infrastructure/config/index.js";
import { QUEUE_NAMES, type QueueName } from "../../../infrastructure/queue/index.js";
import type { ChannelsModule } from "../../channels/index.js";
import type { PostsModule } from "../../posts/index.js";
import type { AdminBotRow, TenantsModule } from "../../tenants/index.js";

export interface InstanceStats {
  readonly tenants: { active: number; disabled: number };
  readonly bots: Record<AdminBotRow["status"], number>;
  readonly channelsActive: number;
  readonly postsScheduled: number;
  readonly postsPublishedToday: number;
  readonly failedJobs24h: number;
  readonly failedJobs24hCapped: boolean;
  readonly queues: Readonly<
    Record<QueueName, { wait: number; active: number; delayed: number; failed: number }>
  >;
}

export interface AdminStatsServiceDeps {
  readonly tenants: TenantsModule;
  readonly channels: ChannelsModule;
  readonly posts: PostsModule;
  readonly queues: Readonly<Record<QueueName, Queue>>;
  readonly config: Pick<AppConfig, "defaultTimezone">;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Aggregates instance health for `/admin`; Task 55 reuses it for the digest. */
export function createAdminStatsService(deps: AdminStatsServiceDeps) {
  return {
    async getInstanceStats(now: Date): Promise<InstanceStats> {
      const day = DateTime.fromJSDate(now, { zone: deps.config.defaultTimezone });
      const from = day.startOf("day").toJSDate();
      const to = day.endOf("day").plus({ millisecond: 1 }).toJSDate();
      const cutoff = now.getTime() - DAY_MS;

      const [tenants, bots, channelsActive, postsScheduled, postsPublishedToday] =
        await Promise.all([
          deps.tenants.instanceQueries.countTenants(),
          deps.tenants.instanceQueries.countBotsByStatus(),
          deps.channels.instanceQueries.countActiveChannels(),
          deps.posts.instanceQueries.countScheduled(),
          deps.posts.instanceQueries.countPublishedBetween(from, to),
        ]);

      let failedJobs24h = 0;
      let failedJobs24hCapped = false;
      const queueCounts = {} as Record<
        QueueName,
        { wait: number; active: number; delayed: number; failed: number }
      >;
      for (const name of Object.values(QUEUE_NAMES)) {
        const queue = deps.queues[name];
        const [failed, counts] = await Promise.all([
          queue.getJobs(["failed"], 0, 999, false),
          queue.getJobCounts("wait", "active", "delayed", "failed"),
        ]);
        if (failed.length >= 1_000) failedJobs24hCapped = true;
        failedJobs24h += failed.filter((job) => (job.finishedOn ?? 0) >= cutoff).length;
        queueCounts[name] = {
          wait: counts.wait ?? 0,
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
        };
      }

      return {
        tenants,
        bots,
        channelsActive,
        postsScheduled,
        postsPublishedToday,
        failedJobs24h,
        failedJobs24hCapped,
        queues: queueCounts,
      };
    },
  };
}

export type AdminStatsService = ReturnType<typeof createAdminStatsService>;
