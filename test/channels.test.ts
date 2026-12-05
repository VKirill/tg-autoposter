import { eq } from "drizzle-orm";
import type { Message, Update, User } from "grammy/types";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createBotApiProvider } from "../src/apps/bot-api-provider.js";
import { createTenantDirectory } from "../src/apps/tenant-directory.js";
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
import { createChannelsModule, type ChannelsModule } from "../src/modules/channels/index.js";
import { channelRepository } from "../src/modules/channels/repositories/channel-repository.js";
import { memberRepository } from "../src/modules/channels/repositories/member-repository.js";
import { channelInvites, type ChannelRow } from "../src/modules/channels/schema.js";
import { createBotCredentialsProvider, createTenantsModule } from "../src/modules/tenants/index.js";
import { botRepository } from "../src/modules/tenants/repositories/bot-repository.js";
import {
  createManualClock,
  DAY_MS,
  MINUTE_MS,
  type ManualClock,
  type TenantContext,
} from "../src/shared/index.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL, testConfig } from "./setup/services.js";
import {
  botTexts,
  botUser,
  connectTestChannel,
  createTenantWithBot,
  deliver,
  lastButtons,
  pressButton,
  sendPrivateMessage,
  setBotMember,
  type ChannelTestEnv,
} from "./support/channel-fixtures.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";
import { callbackQuery, myChatMember, tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_400_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_400_000_002, languageCode: "en", username: "owner" });
const STRANGER = tgUser({ id: 9_400_000_003, languageCode: "en" });
const MEMBER = tgUser({ id: 9_400_000_004, languageCode: "en", username: "member" });
const OTHER = tgUser({ id: 9_400_000_005, languageCode: "en" });
const FULL_CHANNEL_RIGHTS = [
  "can_post_messages",
  "can_edit_messages",
  "can_delete_messages",
  "can_invite_users",
] as const;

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
let app: WebhookServerApp;
let env: ChannelTestEnv;
let bot: FakeBot;
let nextChatId = -1_009_400_000_000;

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
  redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
});

afterAll(async () => {
  await closeRedis(redis);
});

beforeEach(async () => {
  lines = [];
  fake = await startFakeBotApi();
  testDb = await createTestDatabase(logger);
  primary = fake.addBot({ username: "primary_bot", canManageBots: true });
  app = await startWebhookServer(
    testConfig({
      DATABASE_URL: testDb.url,
      TELEGRAM_API_ROOT: fake.url,
      DEFAULT_LOCALE: "en",
      PUBLIC_BASE_URL: "https://tg.test",
      HOSTED_MODE: "true",
      BOT_TOKEN: primary.token,
      ADMIN_TELEGRAM_IDS: String(ADMIN.id),
    }),
    logger,
    { exit: () => {} },
  );
  env = { fake, app, primary };
  bot = await createTenantWithBot(env, OWNER, "tenant_bot");
  fake.clearCalls();
});

afterEach(async () => {
  await app.lifecycle.shutdown("SIGTERM");
  await fake.close();
  await testDb.drop();
});

function en(key: string, params?: Record<string, string | number>): string {
  return i18n.t("en", key, params);
}

function newChatId(): number {
  nextChatId -= 1;
  return nextChatId;
}

async function channelRow(chatId: number): Promise<ChannelRow> {
  const record = await botRepository.findByTelegramBotId(testDb.handle.db, bot.id);
  const row = await channelRepository.findByChat(testDb.handle.db, record?.id ?? "", chatId);
  if (!row) throw new Error(`channel ${chatId} not found`);
  return row;
}

async function ownerContext(role: TenantContext["role"] = "owner", actor = OWNER.id) {
  const record = await botRepository.findByTelegramBotId(testDb.handle.db, bot.id);
  if (!record) throw new Error("tenant bot not stored");
  return { tenantId: record.tenantId, botId: record.id, actorTelegramId: actor, role };
}

/** Tenants + channels modules on the test database, for jobs and clock-driven checks. */
function buildChannels(clock?: ManualClock): ChannelsModule {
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
      updates: { mode: "webhook", publicBaseUrl: "https://tg.test" },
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
  });
  return createChannelsModule({
    db,
    redis,
    pendingInput: createPendingInputStore(redis),
    logger,
    i18n,
    config: { defaultTimezone: "UTC" },
    getBotApi: createBotApiProvider(registry),
    tenantDirectory: createTenantDirectory(tenants),
    openMainMenu: () => Promise.resolve(),
    ...(clock ? { clock } : {}),
  });
}

function chatSharedUpdate(user: User, requestId: number, chatId: number): Update {
  return {
    update_id: Math.floor(Math.random() * 1e9),
    message: {
      message_id: Math.floor(Math.random() * 1e6),
      date: Math.floor(Date.now() / 1000),
      chat: { id: user.id, type: "private", first_name: user.first_name },
      from: user,
      chat_shared: { request_id: requestId, chat_id: chatId },
    } as Message,
  } as Update;
}

function getChatMemberCalls(chatId: number): number {
  return fake
    .calls({ method: "getChatMember", botId: bot.id })
    .filter((call) => Number(call.params.chat_id) === chatId).length;
}

describe("connecting chats", () => {
  it("connects a channel promoted by the owner and shows the rights checklist", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "News",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    expect(row.isActive).toBe(true);
    expect(row.kind).toBe("channel");
    expect(botTexts(env, bot, OWNER)).toEqual([en("channels-connected", { title: "News" })]);

    await pressButton(env, bot, OWNER, `ch|${row.number}|card`);
    const card = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(card).toContain(`<b>News</b>`);
    expect(card).toContain(`✅ ${en("channels-action-publish")}`);
    expect(card).toContain(en("channels-card-rights-optional"));
    expect(card).toContain(
      `▫️ ${en("channels-card-right-missing", { action: en("channels-action-welcome") })}`,
    );
    const cardCall = fake.calls({ method: "editMessageText", botId: bot.id }).at(-1);
    expect(cardCall?.params.parse_mode).toBe("HTML");
  });

  it("escapes the chat title in the HTML channel card and shows missing posting rights", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "A<b> & C",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    setBotMember(env, bot, chatId, "administrator", ["can_post_messages"]);
    await pressButton(env, bot, OWNER, `ch|${row.number}|rf`);
    await pressButton(env, bot, OWNER, `ch|${row.number}|card`);
    const card = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(card).toContain("<b>A&lt;b&gt; &amp; C</b>");
    expect(card).toContain(
      `⚠️ ${en("channels-card-right-missing", { action: en("channels-action-pin") })}`,
    );
  });

  it.each([
    ["addc", "channels-add-channel-prompt"],
    ["addg", "channels-add-group-prompt"],
  ])("sends the chat picker that Telegram accepts for ch|0|%s", async (arg, promptKey) => {
    await pressButton(env, bot, OWNER, `ch|0|${arg}`);
    const sent = fake
      .calls({ method: "sendMessage", botId: bot.id })
      .filter((call) => Number(call.params.chat_id) === OWNER.id)
      .at(-1);
    expect(sent?.params.text).toBe(en(promptKey));
    const request = (
      sent?.params.reply_markup as { keyboard: { request_chat?: Record<string, unknown> }[][] }
    ).keyboard[0]?.[0]?.request_chat;
    expect(request?.user_administrator_rights).toMatchObject({ can_promote_members: true });
  });

  it("sends one connected message when chat_shared follows my_chat_member", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Once",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    await deliver(env, bot, chatSharedUpdate(OWNER, 1, chatId));
    const texts = botTexts(env, bot, OWNER);
    expect(
      texts.filter((text) => text === en("channels-connected", { title: "Once" })),
    ).toHaveLength(1);
    expect(texts.at(-1)).toBe(en("channels-keyboard-done"));
  });

  it("stores the forum kind and the discussion group of a channel", async () => {
    const forumId = newChatId();
    await connectTestChannel(env, bot, { chatId: forumId, kind: "forum", from: OWNER });
    expect((await channelRow(forumId)).kind).toBe("forum");

    const channelId = newChatId();
    const discussionId = newChatId();
    await connectTestChannel(env, bot, {
      chatId: channelId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      linkedChatId: discussionId,
      from: OWNER,
    });
    expect((await channelRow(channelId)).discussionChatId).toBe(discussionId);
  });

  it("keeps a chat added by a stranger pending until the owner approves", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "supergroup",
      title: "Club",
      from: STRANGER,
    });
    const pending = await channelRow(chatId);
    expect(pending.isActive).toBe(false);
    expect(pending.deactivatedReason).toBe("pending_approval");
    expect(botTexts(env, bot, OWNER)).toEqual([
      en("channels-pending-approval", { title: "Club", userId: String(STRANGER.id) }),
    ]);
    expect(lastButtons(env, bot, OWNER)).toEqual([`ch|${pending.number}|on`]);

    await pressButton(env, bot, OWNER, `ch|${pending.number}|on`);
    expect((await channelRow(chatId)).isActive).toBe(true);
  });

  it("marks a kicked bot's chat removed and tells the owner", async () => {
    const chatId = newChatId();
    const chat = await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Gone",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    fake.clearCalls();
    await deliver(
      env,
      bot,
      myChatMember({
        chat,
        from: OWNER,
        oldStatus: "administrator",
        newStatus: "kicked",
        botUser: botUser(bot),
      }),
    );
    const row = await channelRow(chatId);
    expect(row.isActive).toBe(false);
    expect(row.deactivatedReason).toBe("bot_removed");
    expect(botTexts(env, bot, OWNER)).toEqual([en("channels-removed", { title: "Gone" })]);
  });

  it("follows a group that became a supergroup", async () => {
    const oldId = newChatId();
    const newId = newChatId();
    const chat = await connectTestChannel(env, bot, { chatId: oldId, kind: "group", from: OWNER });
    await deliver(env, bot, {
      update_id: Math.floor(Math.random() * 1e9),
      message: {
        message_id: 7,
        date: Math.floor(Date.now() / 1000),
        chat,
        from: OWNER,
        migrate_to_chat_id: newId,
      } as Message,
    } as Update);
    const record = await botRepository.findByTelegramBotId(testDb.handle.db, bot.id);
    const migrated = await channelRepository.findByChat(testDb.handle.db, record?.id ?? "", newId);
    expect(migrated?.kind).toBe("supergroup");
  });

  it("lets group and channel updates pass the access check", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, { chatId, kind: "supergroup", from: OWNER });
    expect(lines.filter((line) => line.msg === "access denied")).toHaveLength(0);
  });
});

describe("rights cache", () => {
  it("uses cached rights for 10 minutes, then reads them live", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const clock = createManualClock(Date.now());
    const channels = buildChannels(clock);
    const tenant = await ownerContext();
    const row = await channelRow(chatId);
    const before = getChatMemberCalls(chatId);

    expect((await channels.api.requireRights(tenant, row.id, ["publish"])).ok).toBe(true);
    expect(getChatMemberCalls(chatId)).toBe(before);

    clock.advance(11 * MINUTE_MS);
    expect((await channels.api.requireRights(tenant, row.id, ["publish"])).ok).toBe(true);
    expect(getChatMemberCalls(chatId)).toBe(before + 1);

    await channels.api.requireRights(tenant, row.id, [], { live: true });
    expect(getChatMemberCalls(chatId)).toBe(before + 2);

    const missing = await channels.api.requireRights(tenant, row.id, ["welcome", "publish", "pin"]);
    expect(missing.ok ? null : missing.error.code).toBe("channel_rights_missing");
    expect(missing.ok ? null : missing.error.params.missing).toBe("welcome");
  });

  it("marks the channel removed when Telegram answers 403", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const channels = buildChannels();
    const row = await channelRow(chatId);
    fake.injectError({
      method: "getChatMember",
      botId: bot.id,
      errorCode: 403,
      description: "Forbidden: bot was kicked",
    });
    const result = await channels.api.requireRights(await ownerContext(), row.id, ["publish"], {
      live: true,
    });
    expect(result.ok ? null : result.error.code).toBe("channel_inactive");
    expect((await channelRow(chatId)).deactivatedReason).toBe("bot_removed");
  });
});

describe("channel card", () => {
  it("sets the time zone by button and by typing it", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const { number } = await channelRow(chatId);

    await pressButton(env, bot, OWNER, `ch|${number}|tz.1`);
    expect((await channelRow(chatId)).timezone).toBe("Europe/Moscow");

    await pressButton(env, bot, OWNER, `ch|${number}|tzm`);
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("channels-timezone-ask"));
    await sendPrivateMessage(env, bot, OWNER, "Mars/Base");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("channels-timezone-invalid"));
    await sendPrivateMessage(env, bot, OWNER, "Asia/Tokyo");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("channels-timezone-saved"));
    expect((await channelRow(chatId)).timezone).toBe("Asia/Tokyo");
  });

  it("answers a stale button during the time zone dialog and Cancel returns to the card", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Zone",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const { number, timezone } = await channelRow(chatId);

    await pressButton(env, bot, OWNER, `ch|${number}|tzm`);
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("channels-timezone-ask"));
    expect(lastButtons(env, bot, OWNER)).toContain(`ch|${number}|tzx`);

    const stale = callbackQuery(OWNER, `ch|${number}|card`, {
      chatId: OWNER.id,
      messageId: 1,
    });
    await deliver(env, bot, stale);
    const staleAnswer = fake
      .calls({ method: "answerCallbackQuery", botId: bot.id })
      .find((call) => call.params.callback_query_id === stale.callback_query?.id);
    expect(staleAnswer?.params.text).toBe(en("common-dialog-active"));
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("channels-timezone-ask"));

    await pressButton(env, bot, OWNER, `ch|${number}|tzx`);
    expect(botTexts(env, bot, OWNER).at(-1)).toContain("<b>Zone</b>");
    expect((await channelRow(chatId)).timezone).toBe(timezone);
  });

  it("disconnects and reconnects a channel", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const { number } = await channelRow(chatId);
    await pressButton(env, bot, OWNER, `ch|${number}|offok`);
    expect((await channelRow(chatId)).deactivatedReason).toBe("disconnected");
    await pressButton(env, bot, OWNER, `ch|${number}|on`);
    expect((await channelRow(chatId)).isActive).toBe(true);
  });

  it("lists channels with status icons", async () => {
    const good = newChatId();
    const weak = newChatId();
    await connectTestChannel(env, bot, {
      chatId: good,
      kind: "channel",
      title: "Good",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    await connectTestChannel(env, bot, {
      chatId: weak,
      kind: "channel",
      title: "Weak",
      rights: ["can_edit_messages"],
      from: OWNER,
    });
    await sendPrivateMessage(env, bot, OWNER, "/channels");
    const last = fake.calls({ method: "sendMessage", botId: bot.id }).at(-1);
    const labels = (
      (last?.params.reply_markup ?? {}) as { inline_keyboard: { text: string }[][] }
    ).inline_keyboard
      .flat()
      .map((button) => button.text);
    expect(labels).toContain("✅ Good");
    expect(labels).toContain("⚠️ Weak");
  });
});

describe("channels navigation", () => {
  it("reaches the main menu from the channels list and the team chooser", async () => {
    await sendPrivateMessage(env, bot, OWNER, "/channels");
    expect(lastButtons(env, bot, OWNER)).toContain("mm|home");
    await pressButton(env, bot, OWNER, "mm|home");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      en("tenants-menu-title", { username: bot.username }),
    );

    await sendPrivateMessage(env, bot, OWNER, "/team");
    expect(lastButtons(env, bot, OWNER)).toContain("mm|home");
    await pressButton(env, bot, OWNER, "mm|home");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      en("tenants-menu-title", { username: bot.username }),
    );
  });

  it("removes the add-channel reply keyboard on Cancel and reopens the channels list", async () => {
    await sendPrivateMessage(env, bot, OWNER, "/addchannel");
    const prompt = fake.calls({ method: "sendMessage", botId: bot.id }).at(-1);
    const markup = prompt?.params.reply_markup as {
      keyboard?: { text: string }[][];
    };
    expect(markup.keyboard?.flat().map((button) => button.text)).toContain(en("common-btn-cancel"));
    const record = await botRepository.findByTelegramBotId(testDb.handle.db, bot.id);
    expect(await redis.exists(`tg:await:${record?.id ?? ""}:${OWNER.id}`)).toBe(1);

    await sendPrivateMessage(env, bot, OWNER, en("common-btn-cancel"));
    expect(await redis.exists(`tg:await:${record?.id ?? ""}:${OWNER.id}`)).toBe(0);
    const cancellation = fake
      .calls({ method: "sendMessage", botId: bot.id })
      .filter(
        (call) =>
          Number(call.params.chat_id) === OWNER.id && call.params.text === en("common-cancelled"),
      )
      .at(-1);
    expect(cancellation?.params.reply_markup).toEqual({ remove_keyboard: true });
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("channels-list-empty"));
    expect(lastButtons(env, bot, OWNER)).toContain("mm|home");
  });

  it("removes the add-channel reply keyboard on Cancel on the primary bot without triggering onboarding", async () => {
    await sendPrivateMessage(env, primary, ADMIN, "/addchannel");
    const record = await botRepository.findByTelegramBotId(testDb.handle.db, primary.id);
    expect(await redis.exists(`tg:await:${record?.id ?? ""}:${ADMIN.id}`)).toBe(1);

    await sendPrivateMessage(env, primary, ADMIN, en("common-btn-cancel"));
    expect(await redis.exists(`tg:await:${record?.id ?? ""}:${ADMIN.id}`)).toBe(0);
    const cancellation = fake
      .calls({ method: "sendMessage", botId: primary.id })
      .filter(
        (call) =>
          Number(call.params.chat_id) === ADMIN.id && call.params.text === en("common-cancelled"),
      )
      .at(-1);
    expect(cancellation?.params.reply_markup).toEqual({ remove_keyboard: true });
    expect(botTexts(env, primary, ADMIN).at(-1)).toBe(en("channels-list-empty"));
    expect(lastButtons(env, primary, ADMIN)).toContain("mm|home");
  });
});

describe("team", () => {
  async function inviteLink(number: number, roleLetter: string): Promise<string> {
    await pressButton(env, bot, OWNER, `tm|${number}|inv.${roleLetter}`);
    const text = botTexts(env, bot, OWNER).at(-1) ?? "";
    const link = /https:\/\/t\.me\/\S+start=join_([A-Za-z0-9_-]{22})/.exec(text);
    if (!link?.[1]) throw new Error(`no invite link in: ${text}`);
    return link[1];
  }

  it("returns from a team opened on the channel card back to that card", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Card",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);

    await pressButton(env, bot, OWNER, `ch|${row.number}|card`);
    expect(lastButtons(env, bot, OWNER)).toContain(`tm|${row.number}|ch.c`);
    await pressButton(env, bot, OWNER, `tm|${row.number}|ch.c`);
    expect(botTexts(env, bot, OWNER).at(-1)).toContain(en("team-title", { title: "Card" }));
    expect(lastButtons(env, bot, OWNER)).toContain(`ch|${row.number}|card`);

    await pressButton(env, bot, OWNER, `tm|${row.number}|inv.c`);
    expect(lastButtons(env, bot, OWNER)).toContain(`tm|${row.number}|inv.e.c`);
    await pressButton(env, bot, OWNER, `tm|${row.number}|inv.e.c`);
    expect(lastButtons(env, bot, OWNER)).toContain(`tm|${row.number}|ch.c`);

    await pressButton(env, bot, OWNER, `tm|${row.number}|ch.c`);
    await pressButton(env, bot, OWNER, `ch|${row.number}|card`);
    expect(botTexts(env, bot, OWNER).at(-1)).toContain("<b>Card</b>");
  });

  it("sends a single-channel team member straight to the team with a main-menu exit", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Solo",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    const token = await inviteLink(row.number, "w");
    await sendPrivateMessage(env, bot, MEMBER, `/start join_${token}`);
    await pressButton(env, bot, OWNER, `tm|${row.number}|p.${MEMBER.id}.9`);
    fake.clearCalls();

    await sendPrivateMessage(env, bot, MEMBER, "/team");
    expect(botTexts(env, bot, MEMBER).at(-1)).toContain(en("team-title", { title: "Solo" }));
    expect(lastButtons(env, bot, MEMBER)).toContain("mm|home");
    expect(lastButtons(env, bot, MEMBER)).not.toContain("tm|0|list");
  });

  it("hides Team from an author and shows a forbidden screen with a main-menu row", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Rights",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    const token = await inviteLink(row.number, "w");
    await sendPrivateMessage(env, bot, MEMBER, `/start join_${token}`);
    fake.clearCalls();

    await sendPrivateMessage(env, bot, MEMBER, "/start");
    expect(botTexts(env, bot, MEMBER).at(-1)).toBe(
      en("tenants-menu-title", { username: bot.username }),
    );
    expect(lastButtons(env, bot, MEMBER)).not.toContain("tm|0|list");

    await pressButton(env, bot, MEMBER, "tm|0|list");
    expect(botTexts(env, bot, MEMBER).at(-1)).toBe(en("common-error-forbidden"));
    expect(lastButtons(env, bot, MEMBER)).toContain("mm|home");

    await pressButton(env, bot, MEMBER, `tm|${row.number}|ch`);
    expect(botTexts(env, bot, MEMBER).at(-1)).toBe(en("common-error-forbidden"));
    expect(lastButtons(env, bot, MEMBER)).toContain("mm|home");
  });

  it("adds an invited user with the role, opens the menu, and refuses a second use", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Team",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    const token = await inviteLink(row.number, "e");

    await sendPrivateMessage(env, bot, MEMBER, `/start join_${token}`);
    const memberTexts = botTexts(env, bot, MEMBER);
    expect(memberTexts[0]).toBe(
      en("team-joined", { channels: "«Team»", role: en("team-role-editor") }),
    );
    expect(memberTexts[1]).toBe(en("tenants-menu-title", { username: bot.username }));
    const member = await memberRepository.findMember(
      testDb.handle.db,
      row.tenantId,
      row.id,
      MEMBER.id,
    );
    expect(member?.role).toBe("editor");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      en("team-joined-notify", { name: "@member", role: en("team-role-editor") }),
    );

    await sendPrivateMessage(env, bot, MEMBER, "/start");
    expect(botTexts(env, bot, MEMBER).at(-1)).toBe(
      en("tenants-menu-title", { username: bot.username }),
    );

    await sendPrivateMessage(env, bot, OTHER, `/start join_${token}`);
    expect(botTexts(env, bot, OTHER)).toEqual([en("channels-invite-invalid")]);
  });

  it("refuses an expired invite", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    const token = await inviteLink(row.number, "e");
    // Eight days later in database time: the 7-day invite is over.
    await testDb.handle.db
      .update(channelInvites)
      .set({ expiresAt: new Date(Date.now() - DAY_MS) })
      .where(eq(channelInvites.tenantId, row.tenantId));

    await sendPrivateMessage(env, bot, MEMBER, `/start join_${token}`);
    expect(botTexts(env, bot, MEMBER)).toEqual([en("channels-invite-invalid")]);
  });

  it("lets authors schedule but not publish immediately", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const row = await channelRow(chatId);
    const token = await inviteLink(row.number, "w");
    await sendPrivateMessage(env, bot, MEMBER, `/start join_${token}`);

    const channels = buildChannels();
    const owner = await channels.api.requirePermission(await ownerContext(), row.id, "publish_now");
    expect(owner.ok).toBe(true);
    const author = await ownerContext("author", MEMBER.id);
    const denied = await channels.api.requirePermission(author, row.id, "publish_now");
    expect(denied.ok ? null : denied.error.code).toBe("permission_forbidden");
    expect((await channels.api.requirePermission(author, row.id, "schedule")).ok).toBe(true);
  });
});

describe("daily rights check", () => {
  it("warns the owner about lost rights", async () => {
    const chatId = newChatId();
    await connectTestChannel(env, bot, {
      chatId,
      kind: "channel",
      title: "Lost",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    setBotMember(env, bot, chatId, "administrator", ["can_edit_messages"]);
    fake.clearCalls();
    const job = buildChannels().jobs.find((registration) => registration.name === "rights-check");
    const summary = await job?.handle({ name: "rights-check", data: {} } as never, undefined);
    expect(summary).toMatchObject({ checked: 1, lost: 1 });
    expect(botTexts(env, bot, OWNER)).toEqual([
      en("channels-rights-lost", {
        title: "Lost",
        // Only can_edit_messages is left: posting, own-post deleting and invites are gone.
        actions: ["publish", "delete", "invite"]
          .map((action) => en(`channels-action-${action}`))
          .join(", "),
      }),
    ]);
  });

  it("marks a chat removed on 403 and keeps going after a 500", async () => {
    const first = newChatId();
    const second = newChatId();
    await connectTestChannel(env, bot, {
      chatId: first,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    await connectTestChannel(env, bot, {
      chatId: second,
      kind: "channel",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });
    const job = buildChannels().jobs.find((registration) => registration.name === "rights-check");

    fake.injectError({
      method: "getChatMember",
      botId: bot.id,
      errorCode: 500,
      description: "Internal Server Error",
      times: 1,
    });
    const failed = await job?.handle({ name: "rights-check", data: {} } as never, undefined);
    expect(failed).toMatchObject({ checked: 2, failed: 1, removed: 0 });

    fake.injectError({
      method: "getChatMember",
      botId: bot.id,
      errorCode: 403,
      description: "Forbidden: bot was kicked",
      times: 1,
    });
    const removed = await job?.handle({ name: "rights-check", data: {} } as never, undefined);
    expect(removed).toMatchObject({ checked: 2, removed: 1 });
  });

  it("is scheduled daily by the worker", async () => {
    const worker = await startWorker(
      testConfig({ DATABASE_URL: testDb.url, TELEGRAM_API_ROOT: fake.url }),
      logger,
      { exit: () => {} },
    );
    const queue = createQueue(QUEUE_NAMES.maintenance, redis);
    try {
      expect(await queue.getJobScheduler("maintenance-rights-check")).toBeTruthy();
    } finally {
      await queue.close();
    }
    await expect(worker.lifecycle.shutdown("SIGTERM")).resolves.toBe(0);
  });
});
