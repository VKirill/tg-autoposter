import { randomUUID } from "node:crypto";

import { QueueEvents, UnrecoverableError, type Job } from "bullmq";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startWebhookServer, type WebhookServerApp } from "../src/apps/webhook-server.js";
import {
  ALERT_DIGEST_JOB,
  ALERT_FLUSH_JOB,
  QUEUE_WATCH_JOB,
  classifyFailure,
  createWebhookHealthAlertHandler,
} from "../src/modules/admin/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  WORKER_HEARTBEAT_KEY,
  closeRedis,
  createQueue,
  createRedisConnection,
  createWorker,
  readWorkerHeartbeat,
  startHeartbeat,
} from "../src/infrastructure/queue/index.js";
import { posts } from "../src/modules/posts/schema.js";
import { MINUTE_MS, createManualClock, type ManualClock } from "../src/shared/index.js";
import { TEST_REDIS_URL, captureLogs, testConfig } from "./setup/services.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { waitFor } from "./support/posting-fixtures.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";

const silentLogger = createLogger({ level: "silent", version: "test" });

interface WebFixture {
  readonly fake: FakeBotApi;
  readonly testDb: TestDatabase;
  readonly app: WebhookServerApp;
  readonly clock: ManualClock;
  readonly primary: FakeBot;
  close(): Promise<void>;
}

let redis: Redis;
const closeFixtures: Array<() => Promise<void>> = [];

async function cleanMonitoringRedis(): Promise<void> {
  const keys = await redis.keys("admin:*");
  if (keys.length > 0) await redis.del(...keys);
  await redis.del(WORKER_HEARTBEAT_KEY);
}

async function startWebFixture(
  input: {
    config?: NodeJS.ProcessEnv;
    logger?: Logger;
  } = {},
): Promise<WebFixture> {
  const logger = input.logger ?? silentLogger;
  const fake = await startFakeBotApi();
  const testDb = await createTestDatabase(logger);
  const primary = fake.addBot({ username: "primary_bot", canManageBots: true });
  const clock = createManualClock(new Date("2026-02-10T09:00:00.000Z"));
  const config = testConfig({
    DATABASE_URL: testDb.url,
    TELEGRAM_API_ROOT: fake.url,
    DEFAULT_LOCALE: "en",
    PUBLIC_BASE_URL: "https://tg.example.test",
    UPDATES_MODE: "webhook",
    HOSTED_MODE: "true",
    BOT_TOKEN: primary.token,
    ADMIN_TELEGRAM_IDS: "111",
    ...input.config,
  });
  try {
    const app = await startWebhookServer(config, logger, { clock, exit: () => {} });
    const fixture: WebFixture = {
      fake,
      testDb,
      app,
      clock,
      primary,
      async close() {
        await app.lifecycle.shutdown("test cleanup");
        await fake.close();
        await testDb.drop();
      },
    };
    closeFixtures.push(fixture.close);
    return fixture;
  } catch (error) {
    await fake.close();
    await testDb.drop();
    throw error;
  }
}

async function runAdminJob(app: WebhookServerApp, name: string): Promise<void> {
  const registration = app.admin.jobs.find((job) => job.name === name);
  if (!registration) throw new Error(`admin job ${name} not registered`);
  await registration.handle({ name } as Job, undefined);
}

function sentMessages(fake: FakeBotApi) {
  return fake.calls({ method: "sendMessage" });
}

beforeAll(async () => {
  redis = createRedisConnection({ url: TEST_REDIS_URL, logger: silentLogger, role: "queue" });
  await redis.ping();
});

beforeEach(cleanMonitoringRedis);

afterEach(async () => {
  while (closeFixtures.length > 0) {
    const close = closeFixtures.pop();
    if (close) await close();
  }
  await cleanMonitoringRedis();
});

afterAll(async () => {
  await closeRedis(redis);
});

describe("monitoring alerts", () => {
  it("deduplicates an alert and sends it again after the dedupe key is gone", async () => {
    const fixture = await startWebFixture({ config: { ALERT_CHAT_ID: "-100500" } });
    const input = {
      kind: "publish_lag" as const,
      key: "dedupe-test",
      severity: "critical" as const,
      params: { count: 1, lagMinutes: 3 },
    };

    await expect(fixture.app.admin.services.alerts.raise(input)).resolves.toBe("sent");
    await expect(fixture.app.admin.services.alerts.raise(input)).resolves.toBe("deduped");
    expect(sentMessages(fixture.fake)).toHaveLength(1);
    expect(Number(sentMessages(fixture.fake)[0]?.params.chat_id)).toBe(-100500);

    await redis.del("admin:alert:dedupe:publish_lag:dedupe-test");
    await expect(fixture.app.admin.services.alerts.raise(input)).resolves.toBe("sent");
    expect(sentMessages(fixture.fake)).toHaveLength(2);
    expect(
      sentMessages(fixture.fake).every((call) => Number(call.params.chat_id) === -100500),
    ).toBe(true);
  });

  it("sends alerts to every configured instance admin when ALERT_CHAT_ID is empty", async () => {
    const fixture = await startWebFixture({ config: { ADMIN_TELEGRAM_IDS: "111,222" } });

    await expect(
      fixture.app.admin.services.alerts.raise({
        kind: "worker_heartbeat_restored",
        key: "recipient-test",
        severity: "info",
        params: { version: "integration-test" },
      }),
    ).resolves.toBe("sent");

    const recipients = sentMessages(fixture.fake)
      .map((call) => Number(call.params.chat_id))
      .sort((left, right) => left - right);
    expect(recipients).toEqual([111, 222]);
  });

  it("reports alerts as undeliverable when there is no primary bot", async () => {
    const lines: string[] = [];
    const fixture = await startWebFixture({
      logger: captureLogs(lines),
      config: { HOSTED_MODE: "false", BOT_TOKEN: "" },
    });

    await expect(
      fixture.app.admin.services.alerts.raise({
        kind: "worker_heartbeat_missing",
        key: "no-primary-test",
        severity: "critical",
        params: { minutes: 2 },
      }),
    ).resolves.toBe("undeliverable");
    expect(lines.join("\n")).toContain("alert undeliverable");
    expect(lines.join("\n")).toContain("no_primary_bot");
  });

  it("counts only permanent failures, skips bot_unavailable and flushes one job_failed alert", async () => {
    const fixture = await startWebFixture();
    const workerConnection = createRedisConnection({
      url: TEST_REDIS_URL,
      logger: silentLogger,
      role: "worker",
    });
    const queueConnection = createRedisConnection({
      url: TEST_REDIS_URL,
      logger: silentLogger,
      role: "queue",
    });
    const eventsConnection = createRedisConnection({
      url: TEST_REDIS_URL,
      logger: silentLogger,
      role: "worker",
    });
    const queue = createQueue(QUEUE_NAMES.integrations, queueConnection);
    const events = new QueueEvents(QUEUE_NAMES.integrations, { connection: eventsConnection });
    const aggregator = fixture.app.admin.services.failures;
    const worker = createWorker({
      queue: QUEUE_NAMES.integrations,
      connection: workerConnection,
      logger: silentLogger,
      processor: async (job) => {
        if (job.name === "unrecoverable-probe") throw new UnrecoverableError("bot_unavailable");
        throw new Error("probe failure");
      },
      onPermanentFailure: (job, error) => {
        const reason = classifyFailure(error);
        if (reason === "bot_unavailable") return;
        void aggregator.record({
          queue: QUEUE_NAMES.integrations,
          jobName: job.name,
          reason,
          jobId: job.id ?? "?",
        });
      },
    });

    try {
      await Promise.all([worker.waitUntilReady(), events.waitUntilReady()]);
      const failing = await queue.add(
        "failure-probe",
        {},
        {
          jobId: `failure-${randomUUID()}`,
          attempts: 2,
          backoff: { type: "fixed", delay: 20 },
        },
      );
      await expect(failing.waitUntilFinished(events, 10_000)).rejects.toThrow();
      const field = `${QUEUE_NAMES.integrations}|failure-probe|Error`;
      await waitFor(async () => (await redis.hget("admin:alert:failures", field)) === "1");

      const unrecoverable = await queue.add(
        "unrecoverable-probe",
        {},
        {
          jobId: `unrecoverable-${randomUUID()}`,
          attempts: 2,
        },
      );
      await expect(unrecoverable.waitUntilFinished(events, 10_000)).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await expect(
        redis.hget(
          "admin:alert:failures",
          `${QUEUE_NAMES.integrations}|unrecoverable-probe|bot_unavailable`,
        ),
      ).resolves.toBeNull();
      await expect(redis.hget("admin:alert:failures", field)).resolves.toBe("1");

      fixture.fake.clearCalls();
      await runAdminJob(fixture.app, ALERT_FLUSH_JOB);
      const sends = sentMessages(fixture.fake);
      expect(sends).toHaveLength(1);
      expect(String(sends[0]?.params.text)).toContain("Jobs failing: integrations / failure-probe");
      expect(String(sends[0]?.params.text)).toContain("1 in 5 min");
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await closeRedis(eventsConnection);
      await closeRedis(queueConnection);
      await closeRedis(workerConnection);
    }
  });

  it("alerts once after a ten-minute backlog and resolves when the queue is empty", async () => {
    const fixture = await startWebFixture();
    const queueConnection = createRedisConnection({
      url: TEST_REDIS_URL,
      logger: silentLogger,
      role: "queue",
    });
    const media = createQueue(QUEUE_NAMES.media, queueConnection);
    const prefix = randomUUID();

    try {
      await media.obliterate({ force: true });
      await media.pause();
      await media.addBulk(
        Array.from({ length: 1_001 }, (_, index) => ({
          name: "backlog-probe",
          data: { index },
          opts: { jobId: `backlog-${prefix}-${index}` },
        })),
      );

      fixture.fake.clearCalls();
      await runAdminJob(fixture.app, QUEUE_WATCH_JOB);
      expect(sentMessages(fixture.fake)).toHaveLength(0);

      fixture.clock.advance(10 * MINUTE_MS);
      await runAdminJob(fixture.app, QUEUE_WATCH_JOB);
      expect(sentMessages(fixture.fake)).toHaveLength(1);
      expect(String(sentMessages(fixture.fake)[0]?.params.text)).toContain(
        "Queue media: 1,001 jobs waiting",
      );

      await media.obliterate({ force: true });
      fixture.clock.advance(MINUTE_MS);
      await runAdminJob(fixture.app, QUEUE_WATCH_JOB);
      expect(sentMessages(fixture.fake)).toHaveLength(2);
      expect(String(sentMessages(fixture.fake)[1]?.params.text)).toContain("Queue media recovered");
    } finally {
      await media.obliterate({ force: true }).catch(() => {});
      await media.close();
      await closeRedis(queueConnection);
    }
  });

  it("raises publish_lag for a scheduled post more than two minutes overdue", async () => {
    const fixture = await startWebFixture();
    await fixture.testDb.handle.db.insert(posts).values({
      tenantId: randomUUID(),
      number: 1,
      status: "scheduled",
      publishAt: new Date(fixture.clock.nowMs() - 3 * MINUTE_MS),
      editorTelegramUserId: 111,
    });

    fixture.fake.clearCalls();
    await runAdminJob(fixture.app, QUEUE_WATCH_JOB);
    const sends = sentMessages(fixture.fake);
    expect(sends).toHaveLength(1);
    expect(String(sends[0]?.params.text)).toContain("Publishing is late: 1 posts");
    expect(String(sends[0]?.params.text)).toContain("oldest by 3 min");
  });

  it("fails production readiness without a worker heartbeat and passes after one appears", async () => {
    const fixture = await startWebFixture({ config: { NODE_ENV: "production" } });
    await redis.del(WORKER_HEARTBEAT_KEY);

    const missing = await fetch(`${fixture.app.address}/readyz`);
    expect(missing.status).toBe(503);
    await expect(missing.json()).resolves.toMatchObject({ checks: { worker: "error" } });

    const heartbeat = startHeartbeat({
      redis,
      logger: silentLogger,
      version: "integration-test",
      clock: fixture.clock,
    });
    try {
      await waitFor(async () => (await readWorkerHeartbeat(redis)) !== null);
      const ready = await fetch(`${fixture.app.address}/readyz`);
      expect(ready.status).toBe(200);
      await expect(ready.json()).resolves.toMatchObject({ checks: { worker: "ok" } });
    } finally {
      await heartbeat.stop();
    }
  });

  it("raises missing and restored worker heartbeat alerts", async () => {
    const fixture = await startWebFixture();
    await redis.del(WORKER_HEARTBEAT_KEY);

    await fixture.app.admin.services.heartbeatWatcher.check();
    fixture.clock.advance(120_000);
    fixture.fake.clearCalls();
    await fixture.app.admin.services.heartbeatWatcher.check();
    expect(sentMessages(fixture.fake)).toHaveLength(1);
    expect(String(sentMessages(fixture.fake)[0]?.params.text)).toContain(
      "The worker has been silent",
    );

    const heartbeat = startHeartbeat({
      redis,
      logger: silentLogger,
      version: "integration-test",
      clock: fixture.clock,
    });
    try {
      await waitFor(async () => (await readWorkerHeartbeat(redis)) !== null);
      await fixture.app.admin.services.heartbeatWatcher.check();
      expect(sentMessages(fixture.fake)).toHaveLength(2);
      expect(String(sentMessages(fixture.fake)[1]?.params.text)).toContain("The worker is back");
    } finally {
      await heartbeat.stop();
    }
  });

  it("sends a quiet daily digest with instance stats", async () => {
    const fixture = await startWebFixture();
    fixture.fake.clearCalls();

    await runAdminJob(fixture.app, ALERT_DIGEST_JOB);
    const sends = sentMessages(fixture.fake);
    expect(sends).toHaveLength(1);
    expect(String(sends[0]?.params.text)).toContain("Tenants:");
    expect(String(sends[0]?.params.text)).toContain("No alerts");
  });

  it("maps a revoked primary bot in a webhook-health summary to primary_bot_revoked", async () => {
    const fixture = await startWebFixture();
    const handler = createWebhookHealthAlertHandler(fixture.app.admin.services.alerts);
    fixture.fake.clearCalls();

    await handler({
      checked: 1,
      problems: [
        {
          botId: "primary-row-id",
          username: "primary_bot",
          isPrimary: true,
          kind: "revoked",
          lastErrorMessage: "Unauthorized",
        },
      ],
    });

    const sends = sentMessages(fixture.fake);
    expect(sends).toHaveLength(1);
    expect(String(sends[0]?.params.text)).toContain("primary bot @primary_bot token was revoked");
  });
});
