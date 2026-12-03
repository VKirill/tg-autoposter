import { Worker } from "bullmq";
import type { Job, Processor, WorkerOptions } from "bullmq";
import type { Redis } from "ioredis";

import type { Logger } from "../logger/index.js";
import { STALLED_INTERVAL_MS } from "./job-defaults.js";
import type { QueueName } from "./queue-names.js";

export interface CreateWorkerOptions<DataType, ResultType> {
  readonly queue: QueueName;
  readonly processor: Processor<DataType, ResultType>;
  readonly connection: Redis;
  readonly logger: Logger;
  readonly concurrency?: number;
  readonly workerOptions?: Omit<WorkerOptions, "connection" | "concurrency" | "autorun">;
  /** Called after the last retry or an unrecoverable failure; must not throw. */
  readonly onPermanentFailure?: (job: Job, error: Error) => void;
}

/** What composition roots need from a running worker. */
export interface WorkerHandle {
  readonly queue: QueueName;
  readonly name: string;
  waitUntilReady(): Promise<void>;
  /** Waits for active jobs to finish (graceful) and closes the worker. */
  close(): Promise<void>;
}

export interface ManagedWorker<DataType = unknown, ResultType = unknown> extends WorkerHandle {
  readonly worker: Worker<DataType, ResultType>;
}

/** Job fields safe to log; job.data is never logged. */
function jobFields(job: Job | undefined) {
  if (!job) return {};
  return {
    jobId: job.id,
    name: job.name,
    attempt: job.attemptsMade + 1,
  };
}

function durationMs(job: Job | undefined): number | undefined {
  if (!job?.processedOn || !job.finishedOn) return undefined;
  return job.finishedOn - job.processedOn;
}

/** Wraps `new Worker` with lifecycle logging and a graceful close. */
export function createWorker<DataType, ResultType>(
  options: CreateWorkerOptions<DataType, ResultType>,
): ManagedWorker<DataType, ResultType> {
  const concurrency = options.concurrency ?? 1;
  const logger = options.logger.child({ queue: options.queue });

  const worker = new Worker<DataType, ResultType>(options.queue, options.processor, {
    stalledInterval: STALLED_INTERVAL_MS,
    ...options.workerOptions,
    connection: options.connection,
    concurrency,
    autorun: true,
  });

  worker.on("ready", () => logger.info({ concurrency }, "worker started"));
  worker.on("active", (job) => logger.debug(jobFields(job), "job active"));
  // After completion BullMQ has already counted the finished attempt.
  worker.on("completed", (job) =>
    logger.debug(
      { ...jobFields(job), attempt: job.attemptsMade, durationMs: durationMs(job) },
      "job completed",
    ),
  );
  worker.on("failed", (job, error) => {
    const attempts = job?.opts.attempts ?? 1;
    const attemptsMade = job?.attemptsMade ?? attempts;
    const permanent = error.name === "UnrecoverableError" || attemptsMade >= attempts;
    const fields = { ...jobFields(job), attempt: attemptsMade, attempts, errorName: error.name };
    if (!permanent) {
      logger.warn(fields, "job failed, will retry");
      return;
    }
    logger.error(fields, "job failed permanently");
    if (!job || !options.onPermanentFailure) return;
    try {
      options.onPermanentFailure(job, error);
    } catch (hookError) {
      logger.warn({ ...jobFields(job), err: hookError }, "permanent failure hook failed");
    }
  });
  worker.on("stalled", (jobId) => logger.warn({ jobId }, "job stalled"));
  worker.on("error", (error) => logger.error({ err: error }, "worker error"));

  return {
    worker,
    queue: options.queue,
    name: worker.name,
    async waitUntilReady() {
      await worker.waitUntilReady();
    },
    async close() {
      logger.info("worker closing");
      await worker.close();
      logger.info("worker closed");
    },
  };
}
