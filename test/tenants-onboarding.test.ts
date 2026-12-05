import type { Update, User } from "grammy/types";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSecretBox, parseEncryptionKey } from "../src/infrastructure/crypto/index.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import { closeRedis, createRedisConnection } from "../src/infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createMenuRegistry,
  createPendingInputStore,
  type PendingInputStore,
} from "../src/infrastructure/telegram/index.js";
import {
  createBotCredentialsProvider,
  createTenantsModule,
  type TenantsModule,
  type UpdatesTarget,
} from "../src/modules/tenants/index.js";
import { botRepository } from "../src/modules/tenants/repositories/bot-repository.js";
import { tenantRepository } from "../src/modules/tenants/repositories/tenant-repository.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL } from "./setup/services.js";
import { createTestBot, type TestBot } from "./support/bot-harness.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";
import { callbackQuery, managedBotUpdate, privateText, tgUser } from "./support/updates.js";

const WEBHOOK: UpdatesTarget = { mode: "webhook", publicBaseUrl: "https://tg.test" };
const POLLING: UpdatesTarget = { mode: "polling" };
const SOURCE = "https://example.test/source";
const A = tgUser({ id: 9_200_000_001 });
const B = tgUser({ id: 9_200_000_002 });

const secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });
let lines: Record<string, unknown>[] = [];
const logger: Logger = createLogger({
  level: "debug",
  version: "test",
  destination: { write: (chunk: string) => void lines.push(JSON.parse(chunk)) },
});
let i18n: I18n;
let redis: Redis;
let pendingInput: PendingInputStore;
let fake: FakeBotApi;
let testDb: TestDatabase;
let primary: FakeBot;

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
  redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
  pendingInput = createPendingInputStore(redis);
});

afterAll(async () => {
  await closeRedis(redis);
});

beforeEach(async () => {
  lines = [];
  fake = await startFakeBotApi();
  testDb = await createTestDatabase(logger);
  primary = fake.addBot({ username: "primary_bot", canManageBots: true });
});

afterEach(async () => {
  await fake.close();
  await testDb.drop();
});

interface Setup {
  readonly tenants: TenantsModule;
  readonly bot: TestBot;
  readonly primaryBotId: string;
}

async function setup(
  options: { hostedMode?: boolean; adminIds?: number[]; updates?: UpdatesTarget } = {},
): Promise<Setup> {
  const apiFactory = createApiFactory({
    apiRoot: fake.url,
    maxRetryAttempts: 0,
    maxDelaySeconds: 1,
  });
  const db = testDb.handle.db;
  const registry = createBotRegistry({
    provider: createBotCredentialsProvider({ db, secretBox, logger }),
    apiFactory,
    logger,
  });
  const tenants = createTenantsModule({
    db,
    config: {
      hostedMode: options.hostedMode ?? false,
      updates: options.updates ?? WEBHOOK,
      botToken: primary.token,
      adminTelegramIds: options.adminIds ?? [],
      sourceCodeUrl: SOURCE,
      defaultLocale: "en",
      defaultTimezone: "UTC",
    },
    secretBox,
    apiFactory,
    registry,
    i18n,
    pendingInput,
    menuRegistry: createMenuRegistry(),
    logger,
  });
  const view = await tenants.instance.ensurePrimaryBot();
  if (!view) throw new Error("primary bot not ready");
  const bot = createTestBot({
    fakeApi: fake,
    fakeBot: primary,
    record: {
      id: view.id,
      tenantId: view.tenantId,
      telegramBotId: view.telegramBotId,
      username: view.username,
      kind: view.kind,
    },
    i18n,
    logger,
    install: (grammyBot) => {
      grammyBot.use(tenants.onboardingComposer);
      grammyBot.command("start", (ctx) => ctx.reply("MENU"));
    },
  });
  fake.clearCalls();
  return { tenants, bot, primaryBotId: view.id };
}

interface SentMessage {
  readonly text: string;
  readonly markup: {
    inline_keyboard?: { text: string; url?: string; callback_data?: string }[][];
    keyboard?: { text: string; request_managed_bot?: unknown }[][];
  };
}

function sentTo(user: User): SentMessage[] {
  return fake
    .calls({ method: "sendMessage", botId: primary.id })
    .filter((call) => Number(call.params.chat_id) === user.id)
    .map((call) => ({
      text: String(call.params.text),
      markup: (call.params.reply_markup ?? {}) as SentMessage["markup"],
    }));
}

function texts(user: User): string[] {
  return sentTo(user).map((message) => message.text);
}

function en(key: string, params?: Record<string, string>): string {
  return i18n.t("en", key, params);
}

function warnings(msg: string): number {
  return lines.filter((line) => line.level === "warn" && line.msg === msg).length;
}

/** A private text that the fake remembers, so `deleteMessage` can remove it. */
function userText(user: User, text: string): Update {
  const update = privateText(user, text);
  fake.rememberMessage(user.id, update.message?.message_id ?? 0);
  return update;
}

describe.each([
  ["webhook", WEBHOOK],
  ["polling", POLLING],
])("self-hosted /start, %s", (_name, updates) => {
  it("row 1: a listed admin reaches the menu", async () => {
    const { bot } = await setup({ updates, adminIds: [A.id] });
    await bot.send(privateText(A, "/start"));
    expect(texts(A)).toEqual(["MENU"]);
  });

  it("row 2: a stranger sees the private-instance text with the source link", async () => {
    const { bot } = await setup({ updates, adminIds: [A.id] });
    await bot.send(privateText(B, "/start"));
    const [message] = sentTo(B);
    expect(message?.text).toBe(en("tenants-private-instance"));
    expect(message?.markup.inline_keyboard?.[0]?.[0]?.url).toBe(SOURCE);
  });

  it("row 3: the first user claims an instance without admins", async () => {
    const { bot } = await setup({ updates });
    await bot.send(privateText(A, "/start"));
    expect(texts(A)).toEqual([en("tenants-owner-claimed"), "MENU"]);
    expect(warnings("instance owner claimed")).toBe(1);
  });

  it("row 4: after a claim, other users see the private text", async () => {
    const { bot } = await setup({ updates });
    await bot.send(privateText(A, "/start"));
    await bot.send(privateText(B, "/start"));
    expect(texts(B)).toEqual([en("tenants-private-instance")]);
  });
});

describe("hosted /start", () => {
  it("row 5: a listed admin reaches the menu", async () => {
    const { bot } = await setup({ hostedMode: true, adminIds: [A.id] });
    await bot.send(privateText(A, "/start"));
    expect(texts(A)).toEqual(["MENU"]);
  });

  it("row 6: a stranger gets the guide with both connect options", async () => {
    const { bot } = await setup({ hostedMode: true, adminIds: [A.id] });
    await bot.send(privateText(B, "/start"));
    const [guide, hint] = sentTo(B);
    expect(guide?.text).toBe(en("tenants-onboarding-guide"));
    expect(guide?.markup.keyboard?.[0]?.[0]?.request_managed_bot).toBeDefined();
    expect(hint?.markup.inline_keyboard?.[0]?.[0]?.callback_data).toBe("tn|paste");
  });

  it("the reply-keyboard cancel button dismisses the managed-bot keyboard", async () => {
    const { bot } = await setup({ hostedMode: true, adminIds: [A.id] });
    await bot.send(privateText(B, "/start"));
    const [guide] = sentTo(B);
    const cancelText = en("common-btn-cancel");
    expect(guide?.markup.keyboard?.[1]?.[0]?.text).toBe(cancelText);

    await bot.send(privateText(B, cancelText));
    const cancelCall = fake
      .calls({ method: "sendMessage", botId: primary.id })
      .filter(
        (call) =>
          Number(call.params.chat_id) === B.id && call.params.text === en("common-cancelled"),
      )
      .at(-1);
    expect(
      (cancelCall?.params.reply_markup as { remove_keyboard?: boolean } | undefined)
        ?.remove_keyboard,
    ).toBe(true);
    expect(texts(B).at(-1)).toBe(en("tenants-onboarding-paste-hint"));
  });

  it("row 7: without admins everyone gets the guide and nobody claims", async () => {
    const { bot } = await setup({ hostedMode: true });
    await bot.send(privateText(B, "/start"));
    expect(texts(B)[0]).toBe(en("tenants-onboarding-guide"));
    expect(warnings("instance owner claimed")).toBe(0);
  });

  it("passes deep links through to the next handler", async () => {
    const { bot } = await setup({ hostedMode: true, adminIds: [A.id] });
    await bot.send(privateText(B, "/start join_abc"));
    expect(texts(B)).toEqual(["MENU"]);
  });
});

describe("paste token flow", () => {
  it("connects a pasted token and deletes the message", async () => {
    const { bot, primaryBotId } = await setup({ hostedMode: true });
    const tenantBot = fake.addBot({ username: "my_posting_bot" });

    await bot.send(callbackQuery(B, "tn|paste", { chatId: B.id, messageId: 1 }));
    expect(fake.calls({ method: "answerCallbackQuery" })).toHaveLength(1);
    expect(texts(B)).toEqual([en("tenants-token-ask")]);
    expect((await pendingInput.peek(primaryBotId, B.id))?.kind).toBe("connect-token");

    const update = userText(B, tenantBot.token);
    await bot.send(update);
    const deletes = fake.calls({ method: "deleteMessage", botId: primary.id });
    expect(deletes[0]?.params.message_id).toBe(update.message?.message_id);

    const row = await botRepository.findByTelegramBotId(testDb.handle.db, tenantBot.id);
    expect(row?.kind).toBe("token");
    const tenant = await tenantRepository.findById(testDb.handle.db, row?.tenantId ?? "");
    expect(tenant?.ownerTelegramUserId).toBe(B.id);
    const connected = sentTo(B).at(-1);
    expect(connected?.text).toBe(en("tenants-token-connected", { username: "my_posting_bot" }));
    expect(connected?.markup.inline_keyboard?.[0]?.[0]?.url).toBe("https://t.me/my_posting_bot");
    expect(await pendingInput.peek(primaryBotId, B.id)).toBeNull();
  });

  it("warns and asks the user to delete the token when deletion fails", async () => {
    const { bot } = await setup({ hostedMode: true });
    const tenantBot = fake.addBot({ username: "undeletable_bot" });
    fake.injectError({
      method: "deleteMessage",
      botId: primary.id,
      errorCode: 400,
      description: "Bad Request: message can't be deleted",
    });
    await bot.send(callbackQuery(B, "tn|paste", { chatId: B.id, messageId: 1 }));
    await bot.send(userText(B, tenantBot.token));
    expect(warnings("token message not deleted")).toBe(1);
    expect(texts(B)).toContain(en("tenants-token-delete-failed"));
    expect(await botRepository.findByTelegramBotId(testDb.handle.db, tenantBot.id)).not.toBeNull();
  });

  it("keeps waiting after an invalid text and refuses an already connected bot", async () => {
    const { bot, primaryBotId } = await setup({ hostedMode: true });
    await bot.send(callbackQuery(B, "tn|paste", { chatId: B.id, messageId: 1 }));
    await bot.send(userText(B, "hello there"));
    expect(texts(B).at(-1)).toBe(en("tenants-error-token-format"));
    expect((await pendingInput.peek(primaryBotId, B.id))?.kind).toBe("connect-token");

    const tenantBot = fake.addBot({ username: "taken_bot" });
    await bot.send(userText(A, tenantBot.token));
    await bot.send(userText(B, tenantBot.token));
    expect(texts(B).at(-1)).toBe(
      en("tenants-error-bot-already-connected", { username: "taken_bot" }),
    );
  });

  it("connects a token pasted without the button in hosted mode", async () => {
    const { bot } = await setup({ hostedMode: true });
    const tenantBot = fake.addBot({ username: "direct_bot" });
    await bot.send(userText(B, tenantBot.token));
    expect(texts(B).at(-1)).toBe(en("tenants-token-connected", { username: "direct_bot" }));
  });

  it("refuses extra bots on a self-hosted instance but still deletes the token", async () => {
    const { bot } = await setup({ adminIds: [A.id] });
    const tenantBot = fake.addBot({ username: "extra_bot" });
    await bot.send(userText(A, tenantBot.token));
    expect(fake.calls({ method: "deleteMessage", botId: primary.id })).toHaveLength(1);
    expect(texts(A)).toEqual([en("tenants-token-not-accepted")]);
    expect(await botRepository.findByTelegramBotId(testDb.handle.db, tenantBot.id)).toBeNull();
  });
});

describe("managed bot flow", () => {
  function botUser(bot: FakeBot): User {
    return { id: bot.id, is_bot: true, first_name: bot.firstName, username: bot.username };
  }

  it("connects, refreshes and disables on owner change", async () => {
    const { bot } = await setup({ hostedMode: true });
    const managed = fake.addBot({ username: "created_bot", managerBotId: primary.id });

    await bot.send(managedBotUpdate(B, botUser(managed)));
    const fetches = fake.calls({ method: "getManagedBotToken", botId: primary.id });
    expect(fetches[0]?.params.user_id).toBe(managed.id);
    const row = await botRepository.findByTelegramBotId(testDb.handle.db, managed.id);
    expect(row?.kind).toBe("managed");
    expect(sentTo(B)).toHaveLength(2);
    expect(texts(B)[0]).toBe(en("tenants-managed-connected", { username: "created_bot" }));

    const fresh = fake.issueNewToken(managed.id);
    await bot.send(managedBotUpdate(B, botUser(managed)));
    const refreshed = await botRepository.findByTelegramBotId(testDb.handle.db, managed.id);
    expect(secretBox.decrypt(refreshed?.encryptedToken ?? "")).toBe(fresh);

    await bot.send(managedBotUpdate(A, botUser(managed)));
    const disabled = await botRepository.findByTelegramBotId(testDb.handle.db, managed.id);
    expect(disabled).toMatchObject({ status: "disabled", lastError: "owner_changed" });
    expect(texts(A)).toEqual([en("tenants-managed-owner-changed", { username: "created_bot" })]);
    expect(warnings("managed bot owner changed")).toBe(1);
  });

  it("ignores managed bot updates when hosted mode is off", async () => {
    const { bot } = await setup({ adminIds: [A.id] });
    const managed = fake.addBot({ username: "ignored_bot", managerBotId: primary.id });
    await bot.send(managedBotUpdate(B, botUser(managed)));
    expect(warnings("managed bot update ignored: hosted mode off")).toBe(1);
    expect(fake.calls()).toHaveLength(0);
  });
});
