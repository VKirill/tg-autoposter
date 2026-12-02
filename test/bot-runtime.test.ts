import type { Job } from "bullmq";
import type { Update, User } from "grammy/types";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startWebhookServer, type WebhookServerApp } from "../src/apps/webhook-server.js";
import { startWorker } from "../src/apps/worker.js";
import { createSecretBox, parseEncryptionKey } from "../src/infrastructure/crypto/index.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  closeRedis,
  createQueue,
  createRedisConnection,
  QUEUE_NAMES,
} from "../src/infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createMenuRegistry,
  createPendingInputStore,
} from "../src/infrastructure/telegram/index.js";
import {
  createBotCredentialsProvider,
  createTenantsModule,
  type TenantsModule,
} from "../src/modules/tenants/index.js";
import { createManualClock, HOUR_MS, type ManualClock } from "../src/shared/index.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL, testConfig } from "./setup/services.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";
import { callbackQuery, managedBotUpdate, privateText, tgUser } from "./support/updates.js";

const PUBLIC_BASE_URL = "https://tg.test";
const ADMIN = tgUser({ id: 9_300_000_001, languageCode: "en" });
const STRANGER = tgUser({ id: 9_300_000_002, languageCode: "en" });
const OWNER = tgUser({ id: 9_300_000_003, languageCode: "en" });

let lines: Record<string, unknown>[] = [];
const logger: Logger = createLogger({
  level: "debug",
  version: "test",
  destination: { write: (chunk: string) => void lines.push(JSON.parse(chunk)) },
});
let i18n: I18n;
let redis: Redis;
let fake: FakeBotApi;
let testDb: TestDatabase;
let primary: FakeBot;
let apps: WebhookServerApp[] = [];

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
  redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
});

afterAll(async () => {
  await closeRedis(redis);
});

beforeEach(async () => {
  lines = [];
  apps = [];
  fake = await startFakeBotApi();
  testDb = await createTestDatabase(logger);
  primary = fake.addBot({ username: "primary_bot", canManageBots: true });
});

afterEach(async () => {
  for (const app of apps) await app.lifecycle.shutdown("SIGTERM");
  await fake.close();
  await testDb.drop();
});

function en(key: string, params?: Record<string, string>): string {
  return i18n.t("en", key, params);
}

function botUser(bot: FakeBot): User {
  return { id: bot.id, is_bot: true, first_name: bot.firstName, username: bot.username };
}

function texts(bot: FakeBot, user: User): string[] {
  return fake
    .calls({ method: "sendMessage", botId: bot.id })
    .filter((call) => Number(call.params.chat_id) === user.id)
    .map((call) => String(call.params.text));
}

function logged(level: string, msg: string): number {
  return lines.filter((line) => line.level === level && line.msg === msg).length;
}

async function start(env: NodeJS.ProcessEnv): Promise<WebhookServerApp> {
  const app = await startWebhookServer(
    testConfig({
      DATABASE_URL: testDb.url,
      TELEGRAM_API_ROOT: fake.url,
      DEFAULT_LOCALE: "en",
      ...env,
    }),
    logger,
    { exit: () => {} },
  );
  apps.push(app);
  return app;
}

async function deliver(app: WebhookServerApp, bot: FakeBot, update: Update): Promise<number> {
  const response = await fake.deliverWebhook(bot.id, update, { baseUrl: app.address });
  return response.status;
}

/** A private text that the fake remembers, so `deleteMessage` can remove it. */
function userText(user: User, text: string): Update {
  const update = privateText(user, text);
  fake.rememberMessage(user.id, update.message?.message_id ?? 0);
  return update;
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("hosted instance over webhooks", () => {
  async function hosted(): Promise<WebhookServerApp> {
    return start({
      PUBLIC_BASE_URL,
      HOSTED_MODE: "true",
      BOT_TOKEN: primary.token,
      ADMIN_TELEGRAM_IDS: String(ADMIN.id),
    });
  }

  it("sets the primary webhook and shows the admin the main menu", async () => {
    const app = await hosted();
    expect(fake.webhookOf(primary.id)?.url.startsWith(`${PUBLIC_BASE_URL}/webhook/`)).toBe(true);

    expect(await deliver(app, primary, privateText(ADMIN, "/start"))).toBe(200);
    expect(texts(primary, ADMIN)).toContain(
      en("tenants-menu-title", { username: primary.username }),
    );
  });

  it("onboards a stranger by pasted token, then serves the tenant bot", async () => {
    const app = await hosted();
    const tenantBot = fake.addBot({ username: "tenant_bot" });

    await deliver(app, primary, privateText(STRANGER, "/start"));
    expect(texts(primary, STRANGER)).toContain(en("tenants-onboarding-guide"));

    await deliver(app, primary, callbackQuery(STRANGER, "tn|paste"));
    await deliver(app, primary, userText(STRANGER, tenantBot.token));
    expect(fake.webhookOf(tenantBot.id)?.url.startsWith(`${PUBLIC_BASE_URL}/webhook/`)).toBe(true);

    expect(await deliver(app, tenantBot, privateText(STRANGER, "/start"))).toBe(200);
    expect(texts(tenantBot, STRANGER)).toContain(
      en("tenants-menu-title", { username: tenantBot.username }),
    );
  });

  it("connects a managed bot and sets its webhook", async () => {
    const app = await hosted();
    const managed = fake.addBot({ username: "managed_bot", managerBotId: primary.id });

    await deliver(app, primary, managedBotUpdate(STRANGER, botUser(managed)));
    expect(fake.webhookOf(managed.id)?.url.startsWith(`${PUBLIC_BASE_URL}/webhook/`)).toBe(true);
  });

  it("rotates a token: the old webhook path is refused, the new one works", async () => {
    const app = await hosted();
    const tenantBot = fake.addBot({ username: "rotating_bot" });
    await deliver(app, primary, callbackQuery(STRANGER, "tn|paste"));
    await deliver(app, primary, userText(STRANGER, tenantBot.token));
    const old = fake.webhookOf(tenantBot.id);
    if (!old) throw new Error("tenant webhook not set");

    await deliver(app, tenantBot, privateText(STRANGER, "/updatebot"));
    const fresh = fake.issueNewToken(tenantBot.id);
    await deliver(app, tenantBot, userText(STRANGER, fresh));
    expect(fake.webhookOf(tenantBot.id)?.url).not.toBe(old.url);

    const oldTarget = new URL(old.url);
    const base = new URL(app.address);
    oldTarget.protocol = base.protocol;
    oldTarget.host = base.host;
    const stale = await fetch(oldTarget, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": old.secretToken ?? "",
      },
      body: JSON.stringify(privateText(STRANGER, "/start")),
    });
    expect(stale.status).toBe(401);
    expect(await deliver(app, tenantBot, privateText(STRANGER, "/start"))).toBe(200);
  });
});

describe("webhook health job", () => {
  interface HealthSetup {
    readonly tenants: TenantsModule;
    readonly clock: ManualClock;
    run(): Promise<unknown>;
  }

  async function healthSetup(): Promise<HealthSetup> {
    const clock = createManualClock(Date.now());
    const db = testDb.handle.db;
    const secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });
    const apiFactory = createApiFactory({
      apiRoot: fake.url,
      maxRetryAttempts: 0,
      maxDelaySeconds: 1,
    });
    const registry = createBotRegistry({
      provider: createBotCredentialsProvider({ db, secretBox, logger }),
      apiFactory,
      logger,
    });
    const tenants = createTenantsModule({
      db,
      config: {
        hostedMode: true,
        updates: { mode: "webhook", publicBaseUrl: PUBLIC_BASE_URL },
        botToken: primary.token,
        adminTelegramIds: [ADMIN.id],
        sourceCodeUrl: "https://example.test/source",
        defaultLocale: "en",
        defaultTimezone: "UTC",
      },
      secretBox,
      apiFactory,
      registry,
      i18n,
      pendingInput: createPendingInputStore(redis),
      menuRegistry: createMenuRegistry(),
      logger,
      clock,
    });
    await tenants.instance.ensurePrimaryBot();
    const registration = tenants.jobs.find((job) => job.name === "webhook-health");
    if (!registration) throw new Error("webhook-health job not registered");
    return {
      tenants,
      clock,
      run: () =>
        registration.handle({ name: "webhook-health", data: {} } as unknown as Job, undefined),
    };
  }

  async function connect(
    tenants: TenantsModule,
    bot: FakeBot,
    kind: "managed" | "token",
  ): Promise<string> {
    const result = await tenants.bots.connectBotByToken(
      { kind: "owner", telegramUserId: OWNER.id },
      bot.token,
      kind,
    );
    if (!result.ok) throw new Error(`connect failed: ${result.error.code}`);
    return result.value.id;
  }

  it("marks a revoked token bot and tells its owner through the primary bot", async () => {
    const { tenants, run } = await healthSetup();
    const bot = fake.addBot({ username: "revoked_bot" });
    const id = await connect(tenants, bot, "token");
    fake.revokeToken(bot.token);
    fake.clearCalls();

    await run();
    expect((await tenants.bots.getBotSystem(id))?.status).toBe("revoked");
    expect(texts(primary, OWNER)).toEqual([
      en("tenants-notify-bot-revoked", { username: bot.username }),
    ]);
  });

  it("refreshes a revoked managed bot token instead of stopping it", async () => {
    const { tenants, run } = await healthSetup();
    const managed = fake.addBot({ username: "managed_ok_bot", managerBotId: primary.id });
    const id = await connect(tenants, managed, "managed");
    fake.issueNewToken(managed.id);
    fake.clearCalls();

    await run();
    expect((await tenants.bots.getBotSystem(id))?.status).toBe("active");
    expect(texts(primary, OWNER)).toEqual([
      en("tenants-notify-managed-refreshed", { username: managed.username }),
    ]);
  });

  it("records a webhook error, escalates after 24 h once, and notifies once", async () => {
    const { tenants, clock, run } = await healthSetup();
    const bot = fake.addBot({ username: "failing_bot" });
    const id = await connect(tenants, bot, "token");
    const error = "Connection refused";
    fake.setWebhookInfo(bot.id, {
      lastErrorMessage: error,
      lastErrorDate: Math.floor(clock.nowMs() / 1000),
    });
    fake.clearCalls();

    await run();
    let view = await tenants.bots.getBotSystem(id);
    expect(view?.status).toBe("active");
    expect(view?.lastError).toBe(error);

    clock.advance(25 * HOUR_MS);
    fake.setWebhookInfo(bot.id, {
      lastErrorMessage: error,
      lastErrorDate: Math.floor(clock.nowMs() / 1000),
    });
    await run();
    view = await tenants.bots.getBotSystem(id);
    expect(view?.status).toBe("error");
    expect(texts(primary, OWNER)).toEqual([
      en("tenants-notify-bot-error", { username: bot.username, error }),
    ]);

    await run();
    expect(texts(primary, OWNER)).toHaveLength(1);
  });
});

describe("self-hosted instance over long polling", () => {
  it("answers the admin and the stranger, then stops polling on shutdown", async () => {
    const app = await start({ BOT_TOKEN: primary.token, ADMIN_TELEGRAM_IDS: String(ADMIN.id) });

    fake.enqueueUpdate(primary.id, privateText(ADMIN, "/start"));
    await waitFor(() =>
      texts(primary, ADMIN).includes(en("tenants-menu-title", { username: primary.username })),
    );

    fake.enqueueUpdate(primary.id, privateText(STRANGER, "/start"));
    await waitFor(() => texts(primary, STRANGER).includes(en("tenants-private-instance")));

    apps = [];
    await expect(app.lifecycle.shutdown("SIGTERM")).resolves.toBe(0);
    const before = fake.calls({ method: "getUpdates", botId: primary.id }).length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fake.calls({ method: "getUpdates", botId: primary.id })).toHaveLength(before);
  });
});

describe("instance without BOT_TOKEN", () => {
  it("warns, stays ready and makes no Telegram calls", async () => {
    const app = await start({});
    expect(logged("warn", "primary bot disabled: BOT_TOKEN not set")).toBe(1);
    expect((await fetch(`${app.address}/readyz`)).status).toBe(200);
    expect(fake.calls()).toHaveLength(0);
  });
});

describe("worker", () => {
  it("upserts the hourly webhook-health scheduler and shuts down cleanly", async () => {
    const worker = await startWorker(
      testConfig({ DATABASE_URL: testDb.url, TELEGRAM_API_ROOT: fake.url }),
      logger,
      { exit: () => {} },
    );
    const queue = createQueue(QUEUE_NAMES.maintenance, redis);
    try {
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers.map((scheduler) => scheduler.key)).toContain("maintenance-webhook-health");
    } finally {
      await queue.close();
    }
    await expect(worker.lifecycle.shutdown("SIGTERM")).resolves.toBe(0);
  });
});
