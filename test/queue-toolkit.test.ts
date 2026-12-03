import { randomUUID } from "node:crypto";

import { Queue, Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it } from "vitest";

import {
  closeRedis,
  createBotRateLimiter,
  createRedisConnection,
  deferJob,
  jobIdFor,
  removeJob,
  removeScheduler,
  scheduleJob,
  upsertScheduler,
} from "../src/infrastructure/queue/index.js";
import { TEST_REDIS_URL, captureLogs } from "./setup/services.js";

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function connection(role: "queue" | "worker"): Redis {
  const client = createRedisConnection({ url: TEST_REDIS_URL, logger: captureLogs(), role });
  cleanups.push(() => closeRedis(client));
  return client;
}

/** A queue with a unique name, obliterated after the test. */
function testQueue(): Queue {
  const queue = new Queue(`qt-${randomUUID()}`, { connection: connection("queue") });
  cleanups.push(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });
  return queue;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("scheduleJob", () => {
  it("schedules, then replaces a delayed job instead of duplicating it", async () => {
    const queue = testQueue();
    const jobId = jobIdFor("publish", randomUUID());

    await expect(
      scheduleJob(queue, "publish", { n: 1 }, { jobId, delayMs: 60_000 }),
    ).resolves.toEqual({
      status: "scheduled",
      jobId,
    });
    await expect(
      scheduleJob(queue, "publish", { n: 2 }, { jobId, delayMs: 120_000 }),
    ).resolves.toEqual({
      status: "replaced",
      jobId,
    });

    const job = await queue.getJob(jobId);
    expect(job?.delay).toBe(120_000);
    expect(job?.data).toEqual({ n: 2 });
    expect(await queue.getJobCountByTypes("delayed", "waiting")).toBe(1);
  });

  it("leaves an active job untouched and reports it", async () => {
    const queue = testQueue();
    const jobId = jobIdFor("publish", randomUUID());
    const started = deferred();
    const release = deferred();
    const worker = new Worker(
      queue.name,
      async () => {
        started.resolve();
        await release.promise;
        return "done";
      },
      { connection: connection("worker") },
    );
    cleanups.push(() => worker.close());

    await scheduleJob(queue, "publish", {}, { jobId, delayMs: 0 });
    await started.promise;

    await expect(scheduleJob(queue, "publish", {}, { jobId, delayMs: 5_000 })).resolves.toEqual({
      status: "active",
      jobId,
    });
    await expect(removeJob(queue, jobId)).resolves.toBe("active");
    expect(await (await queue.getJob(jobId))?.getState()).toBe("active");
    release.resolve();
  });

  it("schedules a completed job id again", async () => {
    const queue = testQueue();
    const jobId = jobIdFor("publish", randomUUID());
    const worker = new Worker(queue.name, async () => "done", { connection: connection("worker") });
    cleanups.push(() => worker.close());
    const completed = new Promise<void>((resolve) => worker.once("completed", () => resolve()));

    await scheduleJob(queue, "publish", {}, { jobId, delayMs: 0 });
    await completed;
    await worker.pause();

    await expect(scheduleJob(queue, "publish", {}, { jobId, delayMs: 60_000 })).resolves.toEqual({
      status: "scheduled",
      jobId,
    });
    expect(await (await queue.getJob(jobId))?.getState()).toBe("delayed");
  });

  it("removes a waiting job and reports missing ids", async () => {
    const queue = testQueue();
    const jobId = jobIdFor("delete", randomUUID());
    await scheduleJob(queue, "delete", {}, { jobId, delayMs: 60_000 });
    await expect(removeJob(queue, jobId)).resolves.toBe("removed");
    await expect(removeJob(queue, jobId)).resolves.toBe("missing");
  });
});

describe("schedulers", () => {
  it("upserts one scheduler per id and removes it", async () => {
    const queue = testQueue();
    const id = jobIdFor("maintenance", "probe");
    const template = { name: "probe", data: { x: 1 } };

    await upsertScheduler(queue, id, { everyMs: 3_600_000 }, template);
    await upsertScheduler(queue, id, { everyMs: 3_600_000 }, template);
    expect(await queue.getJobScheduler(id)).toBeDefined();
    expect(await queue.getJobSchedulersCount()).toBe(1);

    await expect(removeScheduler(queue, id)).resolves.toBe(true);
    await expect(removeScheduler(queue, id)).resolves.toBe(false);
  });
});

describe("bot rate limiter", () => {
  it("limits the bot bucket and keeps bots independent", async () => {
    const limiter = createBotRateLimiter({
      redis: connection("queue"),
      botRatePerSecond: 2,
      logger: captureLogs(),
    });
    const bot = randomUUID();
    expect(await limiter.acquire(bot, null, null)).toEqual({ ok: true });
    expect(await limiter.acquire(bot, null, null)).toEqual({ ok: true });
    const third = await limiter.acquire(bot, null, null);
    expect(third).toMatchObject({ ok: false, bucket: "bot" });
    if (third.ok) throw new Error("expected a wait");
    expect(third.waitMs).toBeGreaterThan(0);
    expect(third.waitMs).toBeLessThanOrEqual(500);

    expect(await limiter.acquire(randomUUID(), null, null)).toEqual({ ok: true });
  });

  it("limits a private chat to one message per second", async () => {
    const limiter = createBotRateLimiter({
      redis: connection("queue"),
      botRatePerSecond: 25,
      logger: captureLogs(),
    });
    const bot = randomUUID();
    expect(await limiter.acquire(bot, 1001, "private")).toEqual({ ok: true });
    const second = await limiter.acquire(bot, 1001, "private");
    expect(second).toMatchObject({ ok: false, bucket: "chat" });
    expect(await limiter.acquire(bot, 1002, "private")).toEqual({ ok: true });
  });

  it("allows a burst of 5 in a channel, then waits about 3 seconds", async () => {
    const limiter = createBotRateLimiter({
      redis: connection("queue"),
      botRatePerSecond: 25,
      logger: captureLogs(),
    });
    const bot = randomUUID();
    for (let i = 0; i < 5; i += 1) {
      expect(await limiter.acquire(bot, -1001, "channel")).toEqual({ ok: true });
    }
    const sixth = await limiter.acquire(bot, -1001, "channel");
    expect(sixth).toMatchObject({ ok: false, bucket: "chat" });
    if (sixth.ok) throw new Error("expected a wait");
    expect(sixth.waitMs).toBeGreaterThan(2_500);
    expect(sixth.waitMs).toBeLessThanOrEqual(3_000);
  });
});

describe("deferJob", () => {
  it("moves the job to delayed without consuming an attempt", async () => {
    const queue = testQueue();
    let runs = 0;
    const worker = new Worker(
      queue.name,
      async (job: Job, token?: string) => {
        runs += 1;
        if (runs === 1) await deferJob(job, token, 100);
        return "done";
      },
      { connection: connection("worker") },
    );
    cleanups.push(() => worker.close());
    const completed = new Promise<Job>((resolve) =>
      worker.once("completed", (job) => resolve(job)),
    );

    await queue.add("publish", {}, { jobId: jobIdFor("publish", randomUUID()), attempts: 3 });
    const job = await completed;
    expect(runs).toBe(2);
    expect(job.attemptsMade).toBe(1);
  });
});
