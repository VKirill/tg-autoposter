import type { Queue } from "bullmq";

import type { Logger } from "../../../infrastructure/logger/index.js";
import { scheduleJob } from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { PostPublishedListener } from "../../posts/index.js";
import type { StatsCheckpoint } from "../schema.js";

export const POST_STATS_JOB = "post-stats";

export interface PostStatsJobData {
  readonly tenantId: string;
  readonly postId: string;
  readonly checkpoint: StatsCheckpoint;
  readonly requestedBy?: number;
}

/** Checkpoint delays after publish. */
export const CHECKPOINT_OFFSETS: Readonly<Record<"1h" | "24h" | "48h", number>> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "48h": 172_800_000,
};

export interface StatsSchedulerDeps {
  readonly logger: Logger;
  readonly statsQueue: Queue;
  readonly clock?: Clock;
}

/**
 * Schedules the three view checkpoints when a post reaches the channel.
 * Registered by the worker as a published listener of the posts module.
 */
export function createPostPublishedStatsListener(deps: StatsSchedulerDeps): PostPublishedListener {
  const clock = deps.clock ?? systemClock;
  return async function onPostPublished(event) {
    for (const [checkpoint, offset] of Object.entries(CHECKPOINT_OFFSETS) as [
      keyof typeof CHECKPOINT_OFFSETS,
      number,
    ][]) {
      const fireAt = event.publishedAt.getTime() + offset;
      await scheduleJob(
        deps.statsQueue,
        POST_STATS_JOB,
        { tenantId: event.tenantId, postId: event.postId, checkpoint },
        {
          jobId: `stats-${event.postId}-${checkpoint}`,
          delayMs: Math.max(0, fireAt - clock.nowMs()),
        },
      );
    }
  };
}
