import { randomUUID } from "node:crypto";

import { QueueEvents } from "bullmq";
import { afterEach, describe, expect, it } from "vitest";

import { startWorker, type WorkerApp } from "../src/apps/worker.js";
import {
  QUEUE_NAMES,
  SYSTEM_JOBS,
  closeRedis,
  createRedisConnection,
  createSystemQueue,
} from "../src/infrastructure/queue/index.js";
import { TEST_REDIS_URL, captureLogs, testConfig } from "./setup/services.js";

let worker: WorkerApp | undefined;
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await worker?.lifecycle.shutdown("test cleanup");
  worker = undefined;
});

describe("queue round trip", () => {
  it("a system:ping job completes through the worker", async () => {
    const logger = captureLogs();
    worker = await startWorker(testConfig(), logger);

    const connection = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    cleanups.push(() => closeRedis(connection));
    const queue = createSystemQueue(connection);
    cleanups.push(() => queue.close());
    // QueueEvents uses blocking reads, so it needs a worker-style connection.
    const eventsConnection = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "worker" });
    cleanups.push(() => closeRedis(eventsConnection));
    const events = new QueueEvents(QUEUE_NAMES.system, { connection: eventsConnection });
    cleanups.push(() => events.close());
    await events.waitUntilReady();

    const requestId = randomUUID();
    const job = await queue.add(SYSTEM_JOBS.ping, { requestId });
    const result = await job.waitUntilFinished(events, 10_000);

    expect(result).toMatchObject({ pong: true, requestId });
    expect(await job.getState()).toBe("completed");
  });
});
