import { eq } from "drizzle-orm";
import type { User } from "grammy/types";
import type { Redis } from "ioredis";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSecretBox, parseEncryptionKey } from "../src/infrastructure/crypto/index.js";
import type { Database } from "../src/infrastructure/db/index.js";
import { startWebhookServer } from "../src/apps/webhook-server.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  closeRedis,
  createQueue,
  createRedisConnection,
  QUEUE_NAMES,
  scheduleJob,
} from "../src/infrastructure/queue/index.js";
import { uuidToHex } from "../src/modules/admin/models/admin-callback.js";
import { announcements } from "../src/modules/admin/schema.js";
import { channels } from "../src/modules/channels/schema.js";
import { posts } from "../src/modules/posts/schema.js";
import {
  bots,
  tenantUsers,
  tenants,
  type BotRow,
  type TenantRow,
} from "../src/modules/tenants/schema.js";
import { createManualClock, type ManualClock } from "../src/shared/index.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL, testConfig } from "./setup/services.js";
import {
  botTexts,
  deliver,
  lastButtons,
  pressButton,
  type ChannelTestEnv,
} from "./support/channel-fixtures.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import {
  createPostingFixture,
  textUpdate,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { createTestDatabase } from "./support/test-database.js";
import { callbackQuery, privateText, tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 111, languageCode: "en" });
const OWNER = tgUser({ id: 9_700_000_002, languageCode: "en", username: "owner" });
const STRANGER = tgUser({ id: 9_700_000_003, languageCode: "ru" });

const logger: Logger = createLogger({ level: "silent", version: "test" });
let i18n: I18n;
let clock: ManualClock;
let fixture: PostingFixture;
let fake: FakeBotApi;
let env: ChannelTestEnv;
let tenantBot: FakeBot;

const secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });
let seedUser = 9_700_100_000;
let seedChat = -9_700_100_000_000;

function en(key: string, params?: Record<string, string | number>): string {
  return i18n.t("en", key, params);
}

const db = (): Database => fixture.db();

async function tenantRowOf(bot: BotRow): Promise<TenantRow> {
  const [row] = await db().select().from(tenants).where(eq(tenants.id, bot.tenantId));
  if (!row) throw new Error("tenant not found");
  return row;
}

async function botRowByUsername(username: string): Promise<BotRow> {
  const [row] = await db().select().from(bots).where(eq(bots.username, username));
  if (!row) throw new Error(`bot ${username} not found`);
  return row;
}

function fullRights() {
  return {
    status: "administrator" as const,
    rights: {
      can_post_messages: true,
      can_edit_messages: true,
      can_delete_messages: true,
      can_pin_messages: true,
      can_invite_users: true,
      can_manage_topics: true,
      can_send_welcome_messages: true,
    },
  };
}

async function seedTenant(input: {
  ownerId?: number;
  status?: "active" | "disabled";
  botCount?: number;
  usernamePrefix: string;
}): Promise<{ tenant: TenantRow; bots: FakeBot[]; rows: BotRow[]; ownerId: number }> {
  const ownerId = input.ownerId ?? ++seedUser;
  const [tenant] = await db()
    .insert(tenants)
    .values({ ownerTelegramUserId: ownerId, status: input.status ?? "active" })
    .returning();
  if (!tenant) throw new Error("tenant insert failed");
  await db()
    .insert(tenantUsers)
    .values({ tenantId: tenant.id, telegramUserId: ownerId, role: "owner" });
  const fakeBots: FakeBot[] = [];
  const rows: BotRow[] = [];
  for (let index = 0; index < (input.botCount ?? 0); index += 1) {
    const fakeBot = fake.addBot({ username: `${input.usernamePrefix}_${index}` });
    fakeBots.push(fakeBot);
    const [row] = await db()
      .insert(bots)
      .values({
        tenantId: tenant.id,
        telegramBotId: fakeBot.id,
        username: fakeBot.username,
        kind: "token",
        encryptedToken: secretBox.encrypt(fakeBot.token),
        botInfo: fake.botInfo(fakeBot.id),
      })
      .returning();
    if (!row) throw new Error("bot insert failed");
    rows.push(row);
  }
  return { tenant, bots: fakeBots, rows, ownerId };
}

async function seedOwners(count: number, prefix: string): Promise<number[]> {
  const ids: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const seeded = await seedTenant({ usernamePrefix: `${prefix}_${index}`, botCount: 0 });
    ids.push(seeded.ownerId);
  }
  return ids;
}

async function seedChannel(tenant: TenantRow, bot: BotRow): Promise<void> {
  seedChat -= 1;
  await db().insert(channels).values({
    tenantId: tenant.id,
    botId: bot.id,
    number: 900,
    telegramChatId: seedChat,
    kind: "channel",
    title: "Extra",
    timezone: "UTC",
    isActive: true,
    botRights: fullRights(),
    rightsCheckedAt: new Date(),
  });
}

async function seedScheduledPosts(
  tenant: TenantRow,
  channelId: string,
  count: number,
): Promise<void> {
  await db()
    .insert(posts)
    .values(
      Array.from({ length: count }, (_, index) => ({
        tenantId: tenant.id,
        number: 800 + index,
        channelId,
        status: "scheduled" as const,
        publishAt: new Date(Date.now() + 3_600_000),
        editorTelegramUserId: OWNER.id,
      })),
    );
}

function callbacksInLastMessage(bot: FakeBot, user: User): string[] {
  const last = fake
    .calls({ botId: bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === user.id,
    )
    .at(-1);
  const markup = (last?.params.reply_markup ?? {}) as {
    inline_keyboard?: { callback_data?: string }[][];
  };
  return (markup.inline_keyboard ?? [])
    .flat()
    .flatMap((button) => (button.callback_data ? [button.callback_data] : []));
}

function callbackRowsInLastMessage(bot: FakeBot, user: User, prefix: string): number {
  const last = fake
    .calls({ botId: bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === user.id,
    )
    .at(-1);
  const markup = (last?.params.reply_markup ?? {}) as {
    inline_keyboard?: { callback_data?: string }[][];
  };
  return (markup.inline_keyboard ?? [])
    .flat()
    .filter((button) => button.callback_data?.startsWith(prefix)).length;
}

async function pressAdmin(data: string): Promise<void> {
  await pressButton(env, env.primary, ADMIN, data);
}

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
});

beforeEach(async () => {
  clock = createManualClock(Date.now());
  fixture = await createPostingFixture({ logger, clock, owner: OWNER, adminId: ADMIN.id });
  ({ fake, env, bot: tenantBot } = fixture);
});

afterEach(async () => {
  await fixture.close();
});

describe("instance admin panel", () => {
  it("denies non-admins, shows seeded stats, pages bots and refuses the primary bot", async () => {
    await deliver(env, env.primary, privateText(STRANGER, "/admin"));
    expect(botTexts(env, env.primary, STRANGER)).toContain(i18n.t("ru", "admin-not-allowed"));

    const ownerBotRow = await botRowByUsername(tenantBot.username);
    const ownerTenant = await tenantRowOf(ownerBotRow);
    const active = await seedTenant({ usernamePrefix: "stats_active", botCount: 1 });
    const disabled = await seedTenant({
      usernamePrefix: "stats_disabled",
      botCount: 1,
      status: "disabled",
    });
    await seedChannel(active.tenant, active.rows[0] as BotRow);
    await seedScheduledPosts(ownerTenant, fixture.channel.id, 5);

    await pressAdmin("adm|stats|0");
    const stats = botTexts(env, env.primary, ADMIN).at(-1) ?? "";
    expect(stats).toContain("Tenants: 3 active, 1 disabled");
    expect(stats).toContain("Bots: 4 active");
    expect(stats).toContain("Channels: 2");
    expect(stats).toContain("Posts: 5 scheduled, 0 published today");
    expect(disabled.tenant.status).toBe("disabled");

    // Nineteen more bots bring the instance to exactly 23 rows: 10 + 10 + 3.
    await seedTenant({ usernamePrefix: "paged", botCount: 19 });
    await pressAdmin("adm|bots|0");
    let text = botTexts(env, env.primary, ADMIN).at(-1) ?? "";
    expect(text).toContain(en("admin-bots-title", { total: 23, page: 1, pages: 3 }).split("\n")[0]);
    expect(callbackRowsInLastMessage(env.primary, ADMIN, "adm|bot|")).toBe(10);
    expect(callbacksInLastMessage(env.primary, ADMIN)).toContain("adm|bots|1");

    await pressAdmin("adm|bots|2");
    text = botTexts(env, env.primary, ADMIN).at(-1) ?? "";
    expect(text).toContain("Page 3 of 3");
    expect(callbackRowsInLastMessage(env.primary, ADMIN, "adm|bot|")).toBe(3);

    const primaryRow = await botRowByUsername("primary_bot");
    await pressAdmin(`adm|botoff!|${uuidToHex(primaryRow.id)}`);
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-cannot-disable-primary"));
    expect((await botRowByUsername("primary_bot")).status).toBe("active");
  });

  it("shows the main-menu row on the admin home and opens the main menu", async () => {
    await deliver(env, env.primary, privateText(ADMIN, "/admin"));
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-home-title"));
    expect(lastButtons(env, env.primary, ADMIN)).toContain("mm|home");

    await pressAdmin("mm|home");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(
      en("tenants-menu-title", { username: "primary_bot" }),
    );
  });

  it("disables a bot everywhere, fails its scheduled publish once, and enables it again", async () => {
    // A successful publish first puts this bot into the worker process's registry
    // cache; the next publish must still re-check the disabled status.
    const warmUp = await fixture.draftFrom(OWNER, textUpdate(OWNER, "warm-up post"));
    await fixture.publishNow(OWNER, warmUp);
    const post = await fixture.draftFrom(OWNER, textUpdate(OWNER, "held post"));
    await db()
      .update(posts)
      .set({ status: "scheduled", publishAt: new Date(clock.nowMs() - 1_000) })
      .where(eq(posts.id, post.id));
    const row = await botRowByUsername(tenantBot.username);
    const hex = uuidToHex(row.id);
    const oldWebhook = fake.webhookOf(tenantBot.id);
    if (!oldWebhook) throw new Error("tenant webhook missing");

    fake.clearCalls();
    await pressAdmin(`adm|botoff|${hex}`);
    await pressAdmin(`adm|botoff!|${hex}`);
    expect((await botRowByUsername(tenantBot.username)).status).toBe("disabled");
    expect(fake.calls({ method: "deleteWebhook", botId: tenantBot.id })).toHaveLength(1);
    expect(botTexts(env, env.primary, OWNER)).toContain(
      en("admin-notice-bot-disabled", { username: tenantBot.username }),
    );

    // A stale Telegram delivery for the old webhook path reaches no handler.
    fake.clearCalls();
    const target = new URL(oldWebhook.url);
    const base = new URL(env.app.address);
    target.protocol = base.protocol;
    target.host = base.host;
    await fetch(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": oldWebhook.secretToken ?? "",
      },
      body: JSON.stringify(privateText(OWNER, "/start")),
    });
    expect(fake.calls({ method: "sendMessage", botId: tenantBot.id })).toHaveLength(0);

    await fixture.posting.publish.add(
      "publish",
      { postId: post.id },
      { jobId: `publish-${post.id}` },
    );
    const failedJob = await waitFor(async () => {
      const job = await fixture.posting.publish.getJob(`publish-${post.id}`);
      return job && (await job.getState()) === "failed" ? job : null;
    });
    expect(failedJob.failedReason).toBe("bot_unavailable");
    expect(failedJob.attemptsMade).toBe(1);
    const failedPost = await db().select().from(posts).where(eq(posts.id, post.id));
    expect(failedPost[0]?.status).toBe("failed");
    expect(failedPost[0]?.lastErrorCode).toBe("bot_unavailable");

    await pressAdmin(`adm|boton|${hex}`);
    expect((await botRowByUsername(tenantBot.username)).status).toBe("active");
    expect(fake.calls({ method: "setWebhook", botId: tenantBot.id }).length).toBeGreaterThan(0);
    expect(botTexts(env, env.primary, OWNER)).toContain(
      en("admin-notice-bot-enabled", { username: tenantBot.username }),
    );
  });

  it("disables and enables a tenant without rewriting bot statuses", async () => {
    const row = await botRowByUsername(tenantBot.username);
    const tenant = await tenantRowOf(row);
    const hex = uuidToHex(tenant.id);

    await pressAdmin(`adm|tenoff!|${hex}`);
    const [disabledTenant] = await db().select().from(tenants).where(eq(tenants.id, tenant.id));
    expect(disabledTenant?.status).toBe("disabled");
    expect((await botRowByUsername(tenantBot.username)).status).toBe("active");
    expect(fake.calls({ method: "deleteWebhook", botId: tenantBot.id }).length).toBeGreaterThan(0);
    expect(botTexts(env, env.primary, OWNER)).toContain(en("admin-notice-tenant-disabled"));

    await pressAdmin(`adm|tenon|${hex}`);
    const [enabledTenant] = await db().select().from(tenants).where(eq(tenants.id, tenant.id));
    expect(enabledTenant?.status).toBe("active");
    expect((await botRowByUsername(tenantBot.username)).status).toBe("active");
    expect(fake.calls({ method: "setWebhook", botId: tenantBot.id }).length).toBeGreaterThan(0);
    expect(botTexts(env, env.primary, OWNER)).toContain(en("admin-notice-tenant-enabled"));
  });
});

describe("polling runtime control", () => {
  it("stops the disabled bot's long poller", async () => {
    const pollingFake = await startFakeBotApi();
    const pollingDb = await createTestDatabase(logger);
    const primary = pollingFake.addBot({ username: "polling_primary", canManageBots: true });
    const tenantBotPolling = pollingFake.addBot({ username: "polling_tenant" });
    const ownerId = 9_700_500_001;
    const [tenant] = await pollingDb.handle.db
      .insert(tenants)
      .values({ ownerTelegramUserId: ownerId, status: "active" })
      .returning();
    if (!tenant) throw new Error("tenant insert failed");
    await pollingDb.handle.db
      .insert(tenantUsers)
      .values({ tenantId: tenant.id, telegramUserId: ownerId, role: "owner" });
    const [botRow] = await pollingDb.handle.db
      .insert(bots)
      .values({
        tenantId: tenant.id,
        telegramBotId: tenantBotPolling.id,
        username: tenantBotPolling.username,
        kind: "token",
        encryptedToken: secretBox.encrypt(tenantBotPolling.token),
        botInfo: pollingFake.botInfo(tenantBotPolling.id),
      })
      .returning();
    if (!botRow) throw new Error("bot insert failed");

    const app = await startWebhookServer(
      testConfig({
        DATABASE_URL: pollingDb.url,
        TELEGRAM_API_ROOT: pollingFake.url,
        DEFAULT_LOCALE: "en",
        UPDATES_MODE: "polling",
        HOSTED_MODE: "false",
        BOT_TOKEN: primary.token,
        ADMIN_TELEGRAM_IDS: String(ADMIN.id),
      }),
      logger,
      { exit: () => {} },
    );
    try {
      const getUpdateCount = () =>
        pollingFake.calls({ method: "getUpdates", botId: tenantBotPolling.id }).length;
      await waitFor(async () => (getUpdateCount() > 0 ? true : null));

      pollingFake.enqueueUpdate(
        primary.id,
        callbackQuery(ADMIN, `adm|botoff!|${uuidToHex(botRow.id)}`, {
          chatId: ADMIN.id,
          messageId: 1,
        }),
      );
      await waitFor(async () => {
        const [row] = await pollingDb.handle.db.select().from(bots).where(eq(bots.id, botRow.id));
        return row?.status === "disabled" ? true : null;
      });

      // One long poll may already be in flight when the loop stops; after it
      // resolves there must be no next `getUpdates` call for this bot.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const settled = getUpdateCount();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(getUpdateCount()).toBe(settled);
    } finally {
      await app.lifecycle.shutdown("SIGTERM");
      await pollingFake.close();
      await pollingDb.drop();
    }
  });
});

describe("owner announcements", () => {
  async function createAnnouncement(): Promise<string> {
    await pressAdmin("adm|annnew|0");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-prompt"));
    await deliver(env, env.primary, textUpdate(ADMIN, "Service announcement"));
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-preview", { total: 25 }));
    const send = callbacksInLastMessage(env.primary, ADMIN).find((data) =>
      data.startsWith("adm|annsend|"),
    );
    if (!send) throw new Error("send callback missing");
    return send;
  }

  async function latestAnnouncement() {
    const rows = await db().select().from(announcements);
    const row = rows.at(-1);
    if (!row) throw new Error("announcement missing");
    return row;
  }

  it("returns Back to the admin home when the announcement prompt is cancelled", async () => {
    await pressAdmin("adm|annnew|0");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-prompt"));
    const cancel = callbacksInLastMessage(env.primary, ADMIN).find((data) =>
      data.startsWith("adm|anncancel|"),
    );
    if (!cancel) throw new Error("cancel callback missing");

    await pressAdmin(cancel);
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("common-cancelled"));
    expect(lastButtons(env, env.primary, ADMIN)).toContain("adm|home|0");

    await pressAdmin("adm|home|0");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-home-title"));
  });

  it("closes the announcement input when the admin opens the main menu", async () => {
    await pressAdmin("adm|annnew|0");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-prompt"));

    await pressAdmin("mm|home");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(
      en("tenants-menu-title", { username: "primary_bot" }),
    );
    const copies = fake.calls({ method: "copyMessage", botId: env.primary.id }).length;
    await deliver(env, env.primary, textUpdate(ADMIN, "Service announcement"));
    expect(fake.calls({ method: "copyMessage", botId: env.primary.id })).toHaveLength(copies);
    expect(botTexts(env, env.primary, ADMIN)).not.toContain(en("admin-ann-preview", { total: 2 }));
  });

  it("answers a stale admin button during the announcement input and keeps waiting", async () => {
    await pressAdmin("adm|annnew|0");
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-prompt"));

    await pressAdmin("adm|stats|0");
    const answers = fake.calls({ method: "answerCallbackQuery", botId: env.primary.id });
    expect(answers.at(-1)?.params.text).toBe(en("common-dialog-active"));
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-prompt"));

    await deliver(env, env.primary, textUpdate(ADMIN, "Service announcement"));
    expect(botTexts(env, env.primary, ADMIN).at(-1)).toBe(en("admin-ann-preview", { total: 2 }));
  });

  it("reaches 24 of 25 owners once, records one block, and a repeated job sends nothing", async () => {
    const ownerIds = await seedOwners(23, "ann_owner");
    const victim = ownerIds[0] as number;
    const send = await createAnnouncement();
    fake.injectError({
      method: "copyMessage",
      botId: env.primary.id,
      chatId: victim,
      errorCode: 403,
      description: "Forbidden: bot was blocked by the user",
    });

    const copyBaseline = fake.calls({ method: "copyMessage", botId: env.primary.id }).length;
    await pressAdmin(send);
    const done = await waitFor(async () => {
      const row = await latestAnnouncement();
      return row.status === "done" ? row : null;
    });
    expect(done.total).toBe(25);
    expect(done.sent).toBe(24);
    expect(done.blocked).toBe(1);
    expect(done.failed).toBe(0);
    expect(fake.calls({ method: "copyMessage", botId: env.primary.id })).toHaveLength(
      copyBaseline + 25,
    );
    expect(botTexts(env, env.primary, ADMIN)).toContain(
      en("admin-ann-done", { sent: 24, blocked: 1, failed: 0 }),
    );

    const copies = fake.calls({ method: "copyMessage", botId: env.primary.id }).length;
    const redis: Redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    const queue = createQueue(QUEUE_NAMES.notifications, redis);
    try {
      await scheduleJob(
        queue,
        "announcement-send",
        { announcementId: done.id },
        { jobId: `announcement-${done.id}`, delayMs: 0 },
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(fake.calls({ method: "copyMessage", botId: env.primary.id })).toHaveLength(copies);
    } finally {
      await queue.close();
      await closeRedis(redis);
    }
  });

  it("stops a sending announcement at the next cancel check", async () => {
    await seedOwners(23, "cancel_owner");
    const send = await createAnnouncement();
    const copyBaseline = fake.calls({ method: "copyMessage", botId: env.primary.id }).length;
    const deliveryCopies = () =>
      fake.calls({ method: "copyMessage", botId: env.primary.id }).length - copyBaseline;
    fake.setLatency(100);
    await pressAdmin(send);
    await waitFor(async () => (deliveryCopies() > 0 ? true : null));
    const started = await latestAnnouncement();
    await pressAdmin(`adm|anncancel|${uuidToHex(started.id)}`);
    await waitFor(async () => {
      const copies = deliveryCopies();
      const row = await latestAnnouncement();
      return copies >= 20 || row.status === "done" ? { copies, row } : null;
    }, 8_000);
    // Let a wrongly continuing sender expose itself beyond the index-20 cancel check.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const copies = deliveryCopies();
    const row = await latestAnnouncement();
    expect(row.status).toBe("cancelled");
    expect(copies).toBeLessThanOrEqual(20);
    expect(copies).toBeGreaterThan(0);
  });
});
