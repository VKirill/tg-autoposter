import type { Processor, Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { Logger } from "../logger/index.js";
import { createQueue } from "./create-queue.js";
import { QUEUE_NAMES } from "./queue-names.js";

export const SYSTEM_JOBS = {
  ping: "ping",
} as const;

/** Payloads hold ids only; `ping` carries a request id for round-trip checks. */
export interface SystemPingData {
  readonly requestId: string;
}

export interface SystemPingResult {
  readonly pong: true;
  readonly requestId: string;
  readonly processedAt: string;
}

export type SystemJobData = SystemPingData;
export type SystemJobResult = SystemPingResult;

export function createSystemQueue(connection: Redis): Queue<SystemJobData, SystemJobResult> {
  return createQueue<SystemJobData, SystemJobResult>(QUEUE_NAMES.system, connection);
}

export function createSystemProcessor(logger: Logger): Processor<SystemJobData, SystemJobResult> {
  return async (job) => {
    if (job.name !== SYSTEM_JOBS.ping) {
      throw new Error(`Unknown system job: ${job.name}`);
    }
    logger.debug({ jobId: job.id, requestId: job.data.requestId }, "system ping processed");
    return { pong: true, requestId: job.data.requestId, processedAt: new Date().toISOString() };
  };
}
