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
  BOT_COMMANDS,
  createBotCredentialsProvider,
  createTenantsModule,
  type BotView,
  type TenantsModule,
} from "../src/modules/tenants/index.js";
import { telegramUserRepository } from "../src/modules/tenants/repositories/telegram-user-repository.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL } from "./setup/services.js";
import { createTestBot, type TestBot } from "./support/bot-harness.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";
import { callbackQuery, privateText, tgUser } from "./support/updates.js";

const OWNER = tgUser({ id: 9_700_000_001, languageCode: "en" });
const ADMIN = tgUser({ id: 9_700_000_002, languageCode: "en" });
const STRANGER = tgUser({ id: 9_700_000_003, languageCode: "en" });
const RU_USER = tgUser({ id: 9_700_000_004, languageCode: "ru" });
const EN_USER = tgUser({ id: 9_700_000_005, languageCode: "en" });
const ADMIN_RU = tgUser({ id: 9_700_000_006, languageCode: "ru" });
const ADMIN_EN = tgUser({ id: 9_700_000_007, languageCode: "en" });

const SUPPORT = "https://t.me/example_support";
const UPDATES = "https://t.me/example_updates";
const SOURCE = "https://example.test/source";

const secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });
const logger: Logger = createLogger({ level: "silent", version: "test" });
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
  readonly primaryView: BotView;
  harness(fakeBot: FakeBot, view: BotView): TestBot;
}

async function world(
  options: {
    readonly helpLinks?: boolean;
    readonly adminIds?: readonly number[];
    readonly hostedMode?: boolean;
  } = {},
): Promise<World> {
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
  const menuRegistry = createMenuRegistry();
  const tenants = createTenantsModule({
    db,
    config: {
      hostedMode: options.hostedMode ?? true,
      updates: { mode: "webhook", publicBaseUrl: "https://tg.test" },
      botToken: primary.token,
      adminTelegramIds: options.adminIds ?? [ADMIN.id],
      sourceCodeUrl: SOURCE,
      supportUrl: options.helpLinks === false ? undefined : SUPPORT,
      updatesChannelUrl: options.helpLinks === false ? undefined : UPDATES,
      defaultLocale: "en",
      defaultTimezone: "UTC",
    },
    secretBox,
    apiFactory,
    registry,
    i18n,
    pendingInput,
    menuRegistry,
    logger,
  });
  const primaryView = await tenants.instance.ensurePrimaryBot();
  if (!primaryView) throw new Error("primary bot not ready");
  await tenants.instance.syncAdmins();
  return {
    tenants,
    primaryView,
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
          if (view.kind === "primary") bot.use(tenants.onboardingComposer);
          bot.use(tenants.preAccessComposer);
          bot.use(tenants.accessMiddleware);
          bot.use(tenants.composer);
        },
      });
    },
  };
}

async function connect(
  w: World,
  username: string,
): Promise<{ fakeBot: FakeBot; view: BotView; bot: TestBot }> {
  const fakeBot = fake.addBot({ username });
  const result = await w.tenants.bots.connectBotByToken(
    { kind: "owner", telegramUserId: OWNER.id },
    fakeBot.token,
    "token",
  );
  if (!result.ok) throw result.error;
  fake.clearCalls();
  return { fakeBot, view: result.value, bot: w.harness(fakeBot, result.value) };
}

interface Button {
  readonly text: string;
  readonly url?: string;
  readonly callback_data?: string;
}

function messages(fakeBot: FakeBot, user: User, method = "sendMessage") {
  return fake
    .calls({ method, botId: fakeBot.id })
    .filter((call) => Number(call.params.chat_id) === user.id);
}

function lastMessage(fakeBot: FakeBot, user: User) {
  return messages(fakeBot, user).at(-1);
}

function lastEdit(fakeBot: FakeBot, user: User) {
  return fake
    .calls({ method: "editMessageText", botId: fakeBot.id })
    .filter((call) => Number(call.params.chat_id) === user.id)
    .at(-1);
}

function buttons(
  call: { readonly params: Readonly<Record<string, unknown>> } | undefined,
): Button[] {
  const markup = call?.params.reply_markup as { inline_keyboard?: Button[][] } | undefined;
  return (markup?.inline_keyboard ?? []).flat();
}

function urls(call: { readonly params: Readonly<Record<string, unknown>> } | undefined): string[] {
  return buttons(call).map((button) => button.url ?? "");
}

function commandList(call: { readonly params: Readonly<Record<string, unknown>> } | undefined) {
  return (call?.params.commands ?? []) as readonly { command: string; description: string }[];
}

function updateText(user: User, text: string): Update {
  return privateText(user, text);
}

describe("/help", () => {
  it("answers in Russian and English and shows configured links", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "help_bot");

    await bot.send(updateText(RU_USER, "/help"));
    const ru = lastMessage(fakeBot, RU_USER);
    expect(ru?.params.text).toBe(i18n.t("ru", "tenants-help-text"));
    expect(urls(ru)).toEqual([SUPPORT, UPDATES, SOURCE]);

    await bot.send(updateText(EN_USER, "/help"));
    const en = lastMessage(fakeBot, EN_USER);
    expect(en?.params.text).toBe(i18n.t("en", "tenants-help-text"));
    expect(urls(en)).toEqual([SUPPORT, UPDATES, SOURCE]);
  });

  it("shows the admin line only to an instance admin in the primary bot", async () => {
    const w = await world();
    const primaryBot = w.harness(primary, w.primaryView);
    await primaryBot.send(updateText(ADMIN, "/help"));
    expect(lastMessage(primary, ADMIN)?.params.text).toBe(
      `${i18n.t("en", "tenants-help-text")}\n${i18n.t("en", "tenants-help-admin-line")}`,
    );

    await primaryBot.send(updateText(STRANGER, "/help"));
    expect(lastMessage(primary, STRANGER)?.params.text).toBe(i18n.t("en", "tenants-help-text"));

    const tenant = await connect(w, "tenant_help_bot");
    await tenant.bot.send(updateText(ADMIN, "/help"));
    expect(lastMessage(tenant.fakeBot, ADMIN)?.params.text).toBe(i18n.t("en", "tenants-help-text"));
  });

  it("omits support and updates buttons when their URLs are not configured", async () => {
    const w = await world({ helpLinks: false });
    const { fakeBot, bot } = await connect(w, "plain_help_bot");
    await bot.send(updateText(EN_USER, "/help"));
    expect(urls(lastMessage(fakeBot, EN_USER))).toEqual([SOURCE]);
  });

  it("opens the same text from the main menu button", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "menu_help_bot");
    await bot.send(updateText(OWNER, "/start"));
    const menu = lastMessage(fakeBot, OWNER);
    expect(buttons(menu).map((button) => button.callback_data)).toContain("help|0|0");

    await bot.send(callbackQuery(OWNER, "help|0|0", { chatId: OWNER.id, messageId: 77 }));
    expect(lastMessage(fakeBot, OWNER)?.params.text).toBe(i18n.t("en", "tenants-help-text"));
  });

  it("shows the main-menu button to a tenant member and opens the menu with it", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "help_nav_bot");

    await bot.send(updateText(OWNER, "/help"));
    expect(buttons(lastMessage(fakeBot, OWNER)).map((button) => button.callback_data)).toContain(
      "mm|home",
    );

    await bot.send(callbackQuery(OWNER, "mm|home", { chatId: OWNER.id, messageId: 78 }));
    expect(lastEdit(fakeBot, OWNER)?.params.text).toBe(
      i18n.t("en", "tenants-menu-title", { username: "help_nav_bot" }),
    );

    await bot.send(updateText(STRANGER, "/help"));
    expect(
      buttons(lastMessage(fakeBot, STRANGER)).map((button) => button.callback_data),
    ).not.toContain("mm|home");
  });
});

describe("/lang navigation", () => {
  it("shows the main-menu button to a tenant member and opens the menu with it", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "lang_nav_bot");

    await bot.send(updateText(OWNER, "/lang"));
    expect(buttons(lastMessage(fakeBot, OWNER)).map((button) => button.callback_data)).toContain(
      "mm|home",
    );

    await bot.send(callbackQuery(OWNER, "mm|home", { chatId: OWNER.id, messageId: 79 }));
    expect(lastEdit(fakeBot, OWNER)?.params.text).toBe(
      i18n.t("en", "tenants-menu-title", { username: "lang_nav_bot" }),
    );

    await bot.send(updateText(STRANGER, "/lang"));
    expect(
      buttons(lastMessage(fakeBot, STRANGER)).map((button) => button.callback_data),
    ).not.toContain("mm|home");
  });

  it("edits the current message when language opens from the main-menu button", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "lang_edit_bot");
    await bot.send(updateText(OWNER, "/start"));
    fake.clearCalls();

    await bot.send(callbackQuery(OWNER, "tn|lang", { chatId: OWNER.id, messageId: 80 }));
    const edit = lastEdit(fakeBot, OWNER);
    expect(edit?.params.text).toBe(i18n.t("en", "tenants-lang-choose"));
    expect(buttons(edit).map((button) => button.callback_data)).toContain("mm|home");
    expect(messages(fakeBot, OWNER)).toHaveLength(0);
  });
});

describe("/lang auto", () => {
  it("stores null and follows Telegram language_code on later replies", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "auto_lang_bot");
    await bot.send(updateText(OWNER, "/lang"));

    await bot.send(callbackQuery(OWNER, "tn|lang|ru", { chatId: OWNER.id, messageId: 10 }));
    expect((await telegramUserRepository.findById(testDb.handle.db, OWNER.id))?.language).toBe(
      "ru",
    );

    await bot.send(callbackQuery(OWNER, "tn|lang|auto", { chatId: OWNER.id, messageId: 11 }));
    expect(
      (await telegramUserRepository.findById(testDb.handle.db, OWNER.id))?.language,
    ).toBeNull();
    const edits = fake.calls({ method: "editMessageText", botId: fakeBot.id });
    expect(edits.at(-1)?.params.text).toBe(i18n.t("en", "tenants-lang-set"));
    expect(lastMessage(fakeBot, OWNER)?.params.text).toBe(
      i18n.t("en", "tenants-menu-title", { username: "auto_lang_bot" }),
    );

    await bot.send(updateText(OWNER, "/start"));
    expect(lastMessage(fakeBot, OWNER)?.params.text).toBe(
      i18n.t("en", "tenants-menu-title", { username: "auto_lang_bot" }),
    );
  });

  it("answers an unknown language choice with the generic error", async () => {
    const w = await world();
    const { fakeBot, bot } = await connect(w, "unknown_lang_bot");
    await bot.send(callbackQuery(OWNER, "tn|lang|fr", { chatId: OWNER.id, messageId: 12 }));
    const answers = fake.calls({ method: "answerCallbackQuery", botId: fakeBot.id });
    expect(answers.at(-1)?.params.text).toBe(i18n.t("en", "common-error-generic"));
  });
});

describe("command menus", () => {
  it("continues with other scopes when one setMyCommands call fails", async () => {
    fake.injectError({
      method: "setMyCommands",
      botId: primary.id,
      errorCode: 400,
      description: "Bad Request: commands too long",
    });
    await world();
    expect(fake.calls({ method: "setMyCommands", botId: primary.id })).toHaveLength(3);
  });

  it("gives an admin the /admin menu when they send /start to the primary bot", async () => {
    // At startup Telegram answers "chat not found" for an admin who never wrote to the bot,
    // so the admin chat scope must be set again once that admin opens the chat.
    const w = await world();
    const primaryBot = w.harness(primary, w.primaryView);
    fake.clearCalls();

    await primaryBot.send(updateText(STRANGER, "/start"));
    await primaryBot.send(updateText(ADMIN, "/start"));

    const scoped = fake
      .calls({ method: "setMyCommands", botId: primary.id })
      .filter((call) => (call.params.scope as { type?: string }).type === "chat");
    expect(scoped).toHaveLength(1);
    expect((scoped[0]?.params.scope as { chat_id?: number }).chat_id).toBe(ADMIN.id);
    expect(commandList(scoped[0])).toEqual([
      ...BOT_COMMANDS.map((spec) => ({
        command: spec.command,
        description: i18n.t("en", spec.descriptionKey),
      })),
      { command: "admin", description: i18n.t("en", "tenants-cmd-admin") },
    ]);
  });

  it("gives a self-hosted owner the /admin menu right after claiming the bot", async () => {
    const w = await world({ hostedMode: false, adminIds: [] });
    const primaryBot = w.harness(primary, w.primaryView);
    fake.clearCalls();

    await primaryBot.send(updateText(OWNER, "/start"));

    expect(messages(primary, OWNER).map((call) => call.params.text)).toContain(
      i18n.t("en", "tenants-owner-claimed"),
    );
    const scoped = fake
      .calls({ method: "setMyCommands", botId: primary.id })
      .filter((call) => (call.params.scope as { type?: string }).type === "chat");
    expect(scoped).toHaveLength(1);
    expect((scoped[0]?.params.scope as { chat_id?: number }).chat_id).toBe(OWNER.id);
    expect(commandList(scoped[0]).map((command) => command.command)).toContain("admin");
  });

  it("still opens the main menu when Telegram rejects the admin command menu", async () => {
    const w = await world();
    const primaryBot = w.harness(primary, w.primaryView);
    fake.clearCalls();
    fake.injectError({
      method: "setMyCommands",
      botId: primary.id,
      errorCode: 400,
      description: "Bad Request: chat not found",
    });

    await primaryBot.send(updateText(ADMIN, "/start"));

    expect(fake.calls({ method: "setMyCommands", botId: primary.id })).toHaveLength(1);
    expect(lastMessage(primary, ADMIN)?.params.text).toBe(
      i18n.t("en", "tenants-menu-title", { username: w.primaryView.username }),
    );
  });

  it("sets no admin chat scopes on tenant bots", async () => {
    const w = await world();
    const fakeBot = fake.addBot({ username: "plain_tenant_bot" });
    const result = await w.tenants.bots.connectBotByToken(
      { kind: "owner", telegramUserId: OWNER.id },
      fakeBot.token,
      "token",
    );
    if (!result.ok) throw result.error;
    const calls = fake.calls({ method: "setMyCommands", botId: fakeBot.id });
    expect(calls).toHaveLength(2);
    expect(
      calls.every((call) => commandList(call).every((command) => command.command !== "admin")),
    ).toBe(true);
  });

  it("sets ru and en menus plus one localized admin chat scope per admin", async () => {
    const db = testDb.handle.db;
    for (const user of [ADMIN_RU, ADMIN_EN]) {
      await telegramUserRepository.upsertSeen(db, {
        telegramUserId: user.id,
        firstName: user.first_name,
        username: user.username ?? null,
        languageCode: user.language_code ?? null,
      });
    }
    await telegramUserRepository.setLanguage(db, ADMIN_RU.id, "ru");
    await telegramUserRepository.setLanguage(db, ADMIN_EN.id, "en");

    await world({ adminIds: [ADMIN_RU.id, ADMIN_EN.id] });
    const calls = fake.calls({ method: "setMyCommands", botId: primary.id });
    expect(calls).toHaveLength(4);

    const baseRu = calls.find(
      (call) =>
        (call.params.scope as { type?: string }).type === "all_private_chats" &&
        call.params.language_code === "ru",
    );
    const baseEn = calls.find(
      (call) =>
        (call.params.scope as { type?: string }).type === "all_private_chats" &&
        call.params.language_code === undefined,
    );
    expect(commandList(baseRu)).toEqual(
      BOT_COMMANDS.map((spec) => ({
        command: spec.command,
        description: i18n.t("ru", spec.descriptionKey),
      })),
    );
    expect(commandList(baseEn)).toEqual(
      BOT_COMMANDS.map((spec) => ({
        command: spec.command,
        description: i18n.t("en", spec.descriptionKey),
      })),
    );

    for (const [user, locale] of [
      [ADMIN_RU, "ru"],
      [ADMIN_EN, "en"],
    ] as const) {
      const scoped = calls.find(
        (call) =>
          (call.params.scope as { type?: string; chat_id?: number }).type === "chat" &&
          (call.params.scope as { chat_id?: number }).chat_id === user.id,
      );
      expect(scoped, `chat scope for ${user.id}`).toBeDefined();
      expect(commandList(scoped)).toEqual([
        ...BOT_COMMANDS.map((spec) => ({
          command: spec.command,
          description: i18n.t(locale, spec.descriptionKey),
        })),
        { command: "admin", description: i18n.t(locale, "tenants-cmd-admin") },
      ]);
    }
  });
});
