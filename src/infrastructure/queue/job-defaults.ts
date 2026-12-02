import type { DefaultJobOptions } from "bullmq";

import { DAY_MS, SECOND_MS } from "../../shared/index.js";

/**
 * Defaults for every queue: 5 attempts with exponential backoff, and capped
 * history so Redis does not grow without bound.
 */
export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = Object.freeze({
  attempts: 5,
  backoff: { type: "exponential", delay: 2_000 },
  removeOnComplete: { age: DAY_MS / 1000, count: 1_000 },
  removeOnFail: { age: (7 * DAY_MS) / 1000, count: 5_000 },
});

/** Stalled-job detection interval for workers. */
export const STALLED_INTERVAL_MS = 30 * SECOND_MS;
