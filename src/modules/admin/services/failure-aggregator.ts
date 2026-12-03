import type { Redis } from "ioredis";

import type { Logger } from "../../../infrastructure/logger/index.js";

export const FAILURE_COUNTS_KEY = "admin:alert:failures";
const FAILURE_DRAINING_KEY = "admin:alert:failures:draining";
const FAILURE_SAMPLES_PREFIX = "admin:alert:failures:samples:";
const FAILURE_TTL_SECONDS = 3_600;
const SAMPLE_COUNT = 5;

export interface PermanentFailureInput {
  readonly queue: string;
  readonly jobName: string;
  readonly reason: string;
  readonly jobId: string;
}

export interface FailureAggregate {
  readonly queue: string;
  readonly jobName: string;
  readonly reason: string;
  readonly count: number;
  readonly sampleJobIds: readonly string[];
}

export interface FailureAggregator {
  record(input: PermanentFailureInput): Promise<void>;
  drain(): Promise<FailureAggregate[]>;
}

function fieldOf(input: Pick<PermanentFailureInput, "queue" | "jobName" | "reason">): string {
  return `${input.queue}|${input.jobName}|${input.reason}`;
}

function parseField(field: string): { queue: string; jobName: string; reason: string } {
  const [queue = "", jobName = "", ...reasonParts] = field.split("|");
  return { queue, jobName, reason: reasonParts.join("|") };
}

/** Short-lived Redis counters of permanent job failures, grouped without any job payload. */
export function createFailureAggregator(deps: {
  readonly redis: Redis;
  readonly logger: Logger;
}): FailureAggregator {
  const logger = deps.logger.child({ component: "failure-aggregator" });

  return {
    async record(input) {
      const field = fieldOf(input);
      const samplesKey = `${FAILURE_SAMPLES_PREFIX}${field}`;
      try {
        await deps.redis
          .multi()
          .hincrby(FAILURE_COUNTS_KEY, field, 1)
          .lpush(samplesKey, input.jobId)
          .ltrim(samplesKey, 0, SAMPLE_COUNT - 1)
          .expire(samplesKey, FAILURE_TTL_SECONDS)
          .expire(FAILURE_COUNTS_KEY, FAILURE_TTL_SECONDS)
          .exec();
      } catch (error) {
        logger.warn(
          { queue: input.queue, jobName: input.jobName, err: error },
          "failure aggregation failed",
        );
      }
    },

    async drain() {
      if ((await deps.redis.exists(FAILURE_COUNTS_KEY)) === 0) return [];
      await deps.redis.rename(FAILURE_COUNTS_KEY, FAILURE_DRAINING_KEY);
      const fields = await deps.redis.hgetall(FAILURE_DRAINING_KEY);
      await deps.redis.del(FAILURE_DRAINING_KEY);

      const aggregates: FailureAggregate[] = [];
      for (const [field, rawCount] of Object.entries(fields)) {
        const samplesKey = `${FAILURE_SAMPLES_PREFIX}${field}`;
        const sampleJobIds = await deps.redis.lrange(samplesKey, 0, SAMPLE_COUNT - 1);
        await deps.redis.del(samplesKey);
        const parts = parseField(field);
        aggregates.push({
          ...parts,
          count: Number(rawCount),
          sampleJobIds: Object.freeze(sampleJobIds),
        });
      }
      return aggregates;
    },
  };
}
