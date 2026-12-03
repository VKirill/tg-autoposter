import { sql } from "drizzle-orm";
import type { Update, User } from "grammy/types";
import type { Redis } from "ioredis";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startWebhookServer, type WebhookServerApp } from "../src/apps/webhook-server.js";
import { startWorker, type WorkerApp } from "../src/apps/worker.js";
import {
  createSecretBox,
  generateWebhookSecret,
  hashWebhookSecret,
  parseEncryptionKey,
} from "../src/infrastructure/crypto/index.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  closeRedis,
  createQueue,
  createRedisConnection,
  QUEUE_NAMES,
} from "../src/infrastructure/queue/index.js";
import { bots, tenants, tenantUsers } from "../src/modules/tenants/schema.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL, testConfig } from "./setup/services.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";
import { privateText, tgUser } from "./support/updates.js";

const PUBLIC_BASE_URL = "https://tg.example.test";
const ADMIN = tgUser({ id: 9_800_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_800_000_002, languageCode: "en" });
const STRANGER = tgUser({ id: 9_800_000_003, languageCode: "en" });
const secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });

let lines: Record<string, unknown>[] = [];
let logger: Logger;
let i18n: I18n;
let fake: FakeBotApi;
let testDb: TestDatabase;
let primary: FakeBot;
let app: WebhookServerApp | undefined;
let worker: WorkerApp | undefined;
let redis: Redis;
let webhookQueue: ReturnType<typeof createQueue>;

function en(key: string, params?: Record<string, string | number>): string {
  return i18n.t("en", key, params);
}

function texts(bot: FakeBot, user: User): string[] {
  return fake
    .calls({ method: "sendMessage", botId: bot.id })
    .filter((call) => Number(call.params.chat_id) === user.id)
    .map((call) => String(call.params.text));
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function deliver(bot: FakeBot, update: Update): Promise<number> {
  if (!app) throw new Error("webhook server is not running");
  const response = await fake.deliverWebhook(bot.id, update, { baseUrl: app.address });
  return response.status;
}

async function seedTenantBot(username = "queued_tenant_bot"): Promise<FakeBot> {
  const db = testDb.handle.db;
  const [tenant] = await db
    .insert(tenants)
    .values({ ownerTelegramUserId: OWNER.id, status: "active" })
    .returning();
  if (!tenant) throw new Error("tenant insert failed");
  await db
    .insert(tenantUsers)
    .values({ tenantId: tenant.id, telegramUserId: OWNER.id, role: "owner" });

  const bot = fake.addBot({ username });
  const secret = generateWebhookSecret();
  const [row] = await db
    .insert(bots)
    .values({
      tenantId: tenant.id,
      telegramBotId: bot.id,
      username: bot.username,
      kind: "token",
      status: "active",
      encryptedToken: secretBox.encrypt(bot.token),
      webhookSecretHash: hashWebhookSecret(secret),
      webhookUrlSet: PUBLIC_BASE_URL,
      botInfo: fake.botInfo(bot.id),
    })
    .returning();
  if (!row) throw new Error("bot insert failed");

  const response = await fetch(`${fake.url}/bot${bot.token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: `${PUBLIC_BASE_URL}/webhook/${row.id}/${secret}`,
      secret_token: secret,
      allowed_updates: ["message", "callback_query", "my_chat_member", "chat_join_request"],
    }),
  });
  if (!response.ok) throw new Error(`fake setWebhook answered ${response.status}`);
  return bot;
}

beforeAll(async () => {
  i18n = await createI18n({
    localesDir: LOCALES_DIR,
    defaultLocale: "en",
    logger: createLogger({ level: "silent", version: "test" }),
  });
});

beforeEach(async () => {
  lines = [];
  logger = createLogger({
    level: "debug",
    version: "test",
    destination: { write: (chunk: string) => void lines.push(JSON.parse(chunk)) },
  });
  fake = await startFakeBotApi();
  testDb = await createTestDatabase(logger);
  primary = fake.addBot({ username: "queued_primary_bot", canManageBots: true });
  redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
  webhookQueue = createQueue(QUEUE_NAMES.webhook, redis);
  await webhookQueue.obliterate({ force: true });

  const config = testConfig({
    DATABASE_URL: testDb.url,
    TELEGRAM_API_ROOT: fake.url,
    DEFAULT_LOCALE: "en",
    PUBLIC_BASE_URL,
    UPDATES_MODE: "webhook",
    HOSTED_MODE: "true",
    BOT_TOKEN: primary.token,
    ADMIN_TELEGRAM_IDS: String(ADMIN.id),
    WEBHOOK_UPDATE_PROCESSING: "queue",
  });
  const options = { exit: () => {} };
  app = await startWebhookServer(config, logger, options);
  worker = await startWorker(config, logger, options);
});

afterEach(async () => {
  await worker?.lifecycle.shutdown("test cleanup");
  await app?.lifecycle.shutdown("test cleanup");
  worker = undefined;
  app = undefined;
  await webhookQueue.close();
  await closeRedis(redis);
  await fake.close();
  await testDb.drop();
});

describe("webhook queue processing", () => {
  it("handles primary, tenant and admin updates once through the worker", async () => {
    expect(await deliver(primary, privateText(STRANGER, "/start"))).toBe(200);
    await waitFor(() => texts(primary, STRANGER).includes(en("tenants-onboarding-guide")));

    const tenantBot = await seedTenantBot();
    const start = privateText(OWNER, "/start");
    const menu = en("tenants-menu-title", { username: tenantBot.username });
    expect(await deliver(tenantBot, start)).toBe(200);
    await waitFor(() => texts(tenantBot, OWNER).includes(menu));
    const menuCount = texts(tenantBot, OWNER).filter((text) => text === menu).length;
    expect(menuCount).toBe(1);

    expect(await deliver(tenantBot, start)).toBe(200);
    expect(await deliver(tenantBot, start)).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(texts(tenantBot, OWNER).filter((text) => text === menu)).toHaveLength(1);

    expect(await deliver(primary, privateText(ADMIN, "/admin"))).toBe(200);
    await waitFor(() => texts(primary, ADMIN).includes(en("admin-home-title")));
  });

  it("logs a failing update without user text and does not retry it", async () => {
    const tenantBot = await seedTenantBot("failing_tenant_bot");
    const secretText = "very-private-queue-text";
    await testDb.handle.db.execute(sql`drop table tenant_users`);

    expect(await deliver(tenantBot, privateText(OWNER, secretText))).toBe(200);
    await waitFor(() => lines.some((line) => line.msg === "update handler failed"));
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(lines.filter((line) => line.msg === "update handler failed")).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toContain(secretText);
    const counts = await webhookQueue.getJobCounts("waiting", "active", "delayed", "failed");
    expect(counts.failed).toBe(0);
    expect(counts.waiting).toBe(0);
    expect(counts.active).toBe(0);
    expect(counts.delayed).toBe(0);
  });

  it("stops webhook intake before the worker finishes the active update", async () => {
    const tenantBot = await seedTenantBot("shutdown_tenant_bot");
    const menu = en("tenants-menu-title", { username: tenantBot.username });
    fake.setLatency(400);

    expect(await deliver(tenantBot, privateText(OWNER, "/start"))).toBe(200);
    await waitFor(() => fake.calls({ method: "sendMessage", botId: tenantBot.id }).length === 1);
    if (!app || !worker) throw new Error("apps are not running");

    await app.lifecycle.shutdown("test shutdown order");
    await expect(fetch(`${app.address}/healthz`)).rejects.toThrow();
    await worker.lifecycle.shutdown("test shutdown order");
    expect(texts(tenantBot, OWNER)).toContain(menu);

    worker = undefined;
  });
});
