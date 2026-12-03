import { Queue } from "bullmq";
import type { Redis } from "ioredis";

import { DEFAULT_JOB_OPTIONS } from "./job-defaults.js";
import type { QueueName } from "./queue-names.js";

/** A producer-side queue with the project's default job options. */
export function createQueue<D, R = unknown, N extends string = string>(
  name: QueueName,
  connection: Redis,
): Queue<D, R, N> {
  return new Queue<D, R, N>(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
}
