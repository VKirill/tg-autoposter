import type { Chat, Update, User } from "grammy/types";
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
  type MenuRegistry,
  type PendingInputStore,
} from "../src/infrastructure/telegram/index.js";
import {
  createBotCredentialsProvider,
  createTenantsModule,
  type BotView,
  type TenantsModule,
} from "../src/modules/tenants/index.js";
import { botRepository } from "../src/modules/tenants/repositories/bot-repository.js";
import { telegramUserRepository } from "../src/modules/tenants/repositories/telegram-user-repository.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL } from "./setup/services.js";
import { createTestBot, type TestBot } from "./support/bot-harness.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";
import { callbackQuery, channelPost, privateText, tgUser } from "./support/updates.js";

const OWNER = tgUser({ id: 9_300_000_001 });
const STRANGER = tgUser({ id: 9_300_000_002 });
const ADMIN = tgUser({ id: 9_300_000_003 });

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

interface World {
  readonly tenants: TenantsModule;
  readonly menu: MenuRegistry;
  readonly primaryView: BotView;
  /** Records which role the sentinel saw. */
  readonly seenRoles: (string | undefined)[];
  readonly channelPosts: number[];
  harness(fakeBot: FakeBot, view: BotView): TestBot;
}

async function world(options: { hostedMode?: boolean } = {}): Promise<World> {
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
  const menu = createMenuRegistry();
  const tenants = createTenantsModule({
    db,
    config: {
      hostedMode: options.hostedMode ?? true,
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
    pendingInput,
    menuRegistry: menu,
    logger,
  });
  const primaryView = await tenants.instance.ensurePrimaryBot();
  if (!primaryView) throw new Error("primary bot not ready");
  await tenants.instance.syncAdmins();
  const seenRoles: (string | undefined)[] = [];
  const channelPosts: number[] = [];
  return {
    tenants,
    menu,
    primaryView,
    seenRoles,
    channelPosts,
    harness(fakeBot, view) {
      return createTestBot({
        fakeApi: fake,
        fakeBot,
        record: {
          id: view.id,
          tenantId: view.tenantId,
          telegramBotId: view.telegramBotId,
          username: view.username,
          kind: view.kind,
        },
        i18n,
        logger,
        install: (bot) => {
          bot.use(tenants.userMiddleware);
          bot.use(tenants.preAccessComposer);
          bot.use(tenants.accessMiddleware);
          bot.use(tenants.composer);
          bot.on("message", async (ctx) => {
            seenRoles.push(ctx.tenant?.role);
            await ctx.reply("PASS");
          });
          bot.on("channel_post", (ctx) => {
            channelPosts.push(ctx.channelPost.message_id);
          });
        },
      });
    },
  };
}

async function connect(
  w: World,
  username: string,
  kind: "token" | "managed" = "token",
): Promise<{ fakeBot: FakeBot; view: BotView; bot: TestBot }> {
  const fakeBot = fake.addBot({
    username,
    ...(kind === "managed" ? { managerBotId: primary.id } : {}),
  });
  const result = await w.tenants.bots.connectBotByToken(
    { kind: "owner", telegramUserId: OWNER.id },
    fakeBot.token,
    kind,
  );
  if (!result.ok) throw result.error;
  fake.clearCalls();
  return { fakeBot, view: result.value, bot: w.harness(fakeBot, result.value) };
}

interface Sent {
  readonly text: string;
  readonly markup: { inline_keyboard?: { text: string; url?: string; callback_data?: string }[][] };
}

function sent(fakeBot: FakeBot, user: User, method = "sendMessage"): Sent[] {
  return fake
    .calls({ method, botId: fakeBot.id })
    .filter((call) => Number(call.params.chat_id) === user.id)
    .map((call) => ({
      text: String(call.params.text),
      markup: (call.params.reply_markup ?? {}) as Sent["markup"],
    }));
}

function callbacks(message: Sent | undefined): string[] {
  return (message?.markup.inline_keyboard ?? []).flat().map((button) => button.callback_data ?? "");
}

function en(key: string, params?: Record<string, string>): string {
  return i18n.t("en", key, params);
}

function userText(user: User, text: string): Update {
  const update = privateText(user, text);
  fake.rememberMessage(user.id, update.message?.message_id ?? 0);
  return update;
}

describe("main menu", () => {
  it("shows registered sections in order and hides invisible ones", async () => {
    const w = await world();
    w.menu.add([
      {
        id: "hidden",
        order: 5,
        labelKey: "tenants-menu-bot",
        callback: "x|hidden",
        visible: () => false,
      },
      {
        id: "first",
        order: 10,
        labelKey: "tenants-menu-lang",
        callback: "x|first",
        visible: () => true,
      },
    ]);
    const { fakeBot, bot } = await connect(w, "menu_bot");
    await bot.send(privateText(OWNER, "/start"));
    const [menu] = sent(fakeBot, OWNER);
    expect(menu?.text).toBe(en("tenants-menu-title", { username: "menu_bot" }));
    expect(callbacks(menu)).toEqual(["x|first", "tn|bot", "tn|lang", "help|0|0"]);
  });
});

describe("access", () => {
  it("answers strangers in a hosted tenant bot with a link to the primary bot", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "private_bot");
    await bot.send(privateText(STRANGER, "hello"));
    const [reply] = sent(fakeBot, STRANGER);
    expect(reply?.text).toBe(en("tenants-bot-private"));
    expect(reply?.markup.inline_keyboard?.[0]?.[0]?.url).toBe("https://t.me/primary_bot");
    expect(w.seenRoles).toEqual([]);
  });

  it("gives no link on a self-hosted instance", async () => {
    const w = await world({ hostedMode: false });
    const { fakeBot, bot } = await connect(w, "selfhosted_bot");
    await bot.send(privateText(STRANGER, "hello"));
    const [reply] = sent(fakeBot, STRANGER);
    expect(reply?.text).toBe(en("tenants-bot-private"));
    expect(reply?.markup.inline_keyboard).toBeUndefined();
  });

  it("sends strangers of the hosted primary bot to /start", async () => {
    const w = await world();
    const bot = w.harness(primary, w.primaryView);
    fake.clearCalls();
    await bot.send(privateText(STRANGER, "hello"));
    expect(sent(primary, STRANGER).map((m) => m.text)).toEqual([en("tenants-onboarding-hint")]);
  });

  it("lets deep links and channel posts through and alerts on stranger callbacks", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "pass_bot");
    await bot.send(privateText(STRANGER, "/start join_x"));
    expect(sent(fakeBot, STRANGER).map((m) => m.text)).toEqual(["PASS"]);

    const channel: Chat.ChannelChat = { id: -100777, type: "channel", title: "News" };
    await bot.send(channelPost(channel, "post"));
    expect(w.channelPosts).toHaveLength(1);

    await bot.send(callbackQuery(STRANGER, "tn|bot", { chatId: STRANGER.id, messageId: 1 }));
    const answers = fake.calls({ method: "answerCallbackQuery", botId: fakeBot.id });
    expect(answers[0]?.params.show_alert).toBe(true);
    expect(answers[0]?.params.text).toBe(en("tenants-access-denied-short"));
  });

  it("admits members approved by the registered resolver", async () => {
    const w = await world();
    w.tenants.registerMemberResolver({
      resolve: async ({ telegramUserId }) =>
        telegramUserId === STRANGER.id ? { role: "editor" } : null,
    });
    expect(() => w.tenants.registerMemberResolver({ resolve: async () => null })).toThrow(
      "member resolver already registered",
    );
    const { fakeBot, bot } = await connect(w, "team_bot");
    await bot.send(privateText(STRANGER, "hello"));
    expect(sent(fakeBot, STRANGER).map((m) => m.text)).toEqual(["PASS"]);
    expect(w.seenRoles).toEqual(["editor"]);

    await bot.send(privateText(STRANGER, "/bot"));
    expect(sent(fakeBot, STRANGER).at(-1)?.text).toBe(en("common-error-forbidden"));
  });
});

describe("bot settings", () => {
  it("shows the right rotate button for each bot kind", async () => {
    const w = await world();
    const token = await connect(w, "token_kind_bot");
    await token.bot.send(privateText(OWNER, "/bot"));
    const card = sent(token.fakeBot, OWNER)[0];
    expect(card?.text).toContain("@token_kind_bot");
    expect(callbacks(card)).toEqual(["tn|tok", "mm|home"]);

    await token.bot.send(privateText(OWNER, "/settings"));
    const settingsCard = sent(token.fakeBot, OWNER).at(-1);
    expect(settingsCard?.text).toBe(card?.text);
    expect(callbacks(settingsCard)).toEqual(["tn|tok", "mm|home"]);

    const managed = await connect(w, "managed_kind_bot", "managed");
    await managed.bot.send(privateText(OWNER, "/bot"));
    expect(callbacks(sent(managed.fakeBot, OWNER)[0])).toEqual(["tn|rot", "mm|home"]);

    const primaryBot = w.harness(primary, w.primaryView);
    fake.clearCalls();
    await primaryBot.send(privateText(ADMIN, "/bot"));
    expect(callbacks(sent(primary, ADMIN)[0])).toEqual(["mm|home"]);

    await primaryBot.send(privateText(ADMIN, "/updatebot"));
    expect(sent(primary, ADMIN).at(-1)?.text).toBe(en("tenants-updatebot-primary"));
  });

  it("/updatebot rotates a pasted token and answers through the new token", async () => {
    const w = await world();
    const { fakeBot, view, bot } = await connect(w, "rotating_bot");
    await bot.send(privateText(OWNER, "/updatebot"));
    expect(sent(fakeBot, OWNER).at(-1)?.text).toBe(en("tenants-updatebot-ask"));

    const fresh = fake.issueNewToken(fakeBot.id);
    const paste = userText(OWNER, fresh);
    await bot.send(paste);

    const deletes = fake.calls({ method: "deleteMessage", botId: fakeBot.id });
    expect(deletes.at(-1)?.params.message_id).toBe(paste.message?.message_id);
    const row = await botRepository.findById(testDb.handle.db, view.id);
    expect(secretBox.decrypt(row?.encryptedToken ?? "")).toBe(fresh);
    expect(sent(fakeBot, OWNER).at(-1)?.text).toBe(en("tenants-token-rotated"));
    expect(w.seenRoles).toEqual([]);
  });

  it("rotates a managed bot through the primary bot", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "managed_rot_bot", "managed");
    await bot.send(callbackQuery(OWNER, "tn|rot|y", { chatId: OWNER.id, messageId: 1 }));
    expect(fake.calls({ method: "replaceManagedBotToken", botId: primary.id })).toHaveLength(1);
    expect(sent(fakeBot, OWNER).at(-1)?.text).toBe(en("tenants-token-rotated"));
  });

  it("deletes a token pasted outside /updatebot", async () => {
    const w = await world();
    const { fakeBot, view, bot } = await connect(w, "guarded_bot");
    const other = fake.addBot({ username: "other_bot" });
    await bot.send(userText(OWNER, other.token));
    expect(fake.calls({ method: "deleteMessage", botId: fakeBot.id })).toHaveLength(1);
    expect(sent(fakeBot, OWNER).map((m) => m.text)).toEqual([en("tenants-token-use-updatebot")]);
    expect(w.seenRoles).toEqual([]);
    const row = await botRepository.findById(testDb.handle.db, view.id);
    expect(secretBox.decrypt(row?.encryptedToken ?? "")).toBe(fakeBot.token);
  });
});

describe("/lang", () => {
  it("stores the language and uses it afterwards", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "lang_bot");
    await bot.send(privateText(OWNER, "/lang"));
    expect(callbacks(sent(fakeBot, OWNER)[0])).toEqual([
      "tn|lang|ru",
      "tn|lang|en",
      "tn|lang|auto",
      "mm|home",
    ]);

    await bot.send(callbackQuery(OWNER, "tn|lang|ru", { chatId: OWNER.id, messageId: 1 }));
    const edits = fake.calls({ method: "editMessageText", botId: fakeBot.id });
    expect(edits.at(-1)?.params.text).toBe(i18n.t("ru", "tenants-lang-set"));
    expect((await telegramUserRepository.findById(testDb.handle.db, OWNER.id))?.language).toBe(
      "ru",
    );

    await bot.send(privateText(OWNER, "/start"));
    expect(sent(fakeBot, OWNER).at(-1)?.text).toBe(
      i18n.t("ru", "tenants-menu-title", { username: "lang_bot" }),
    );

    await bot.send(callbackQuery(OWNER, "tn|lang|en", { chatId: OWNER.id, messageId: 1 }));
    expect((await telegramUserRepository.findById(testDb.handle.db, OWNER.id))?.language).toBe(
      "en",
    );
    await bot.send(privateText(OWNER, "/start"));
    expect(sent(fakeBot, OWNER).at(-1)?.text).toBe(
      en("tenants-menu-title", { username: "lang_bot" }),
    );
  });
});
