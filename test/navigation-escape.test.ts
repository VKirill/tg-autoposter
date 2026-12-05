import { eq } from "drizzle-orm";
import type { Update } from "grammy/types";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createI18n,
  LOCALES_DIR,
  type I18n,
  type I18nParams,
} from "../src/infrastructure/i18n/index.js";
import { createLogger } from "../src/infrastructure/logger/index.js";
import { closeRedis, createRedisConnection } from "../src/infrastructure/queue/index.js";
import { MAIN_MENU_CALLBACK } from "../src/infrastructure/telegram/index.js";
import { advertisers } from "../src/modules/analytics/schema.js";
import { broadcasts } from "../src/modules/audience/schema.js";
import { channels } from "../src/modules/channels/schema.js";
import { posts } from "../src/modules/posts/schema.js";
import { createManualClock } from "../src/shared/index.js";
import { captureLogs, TEST_REDIS_URL, type CapturedLogs } from "./setup/services.js";
import { deliver } from "./support/channel-fixtures.js";
import { startFakeLlm, type FakeLlmServer } from "./support/fake-llm.js";
import { createFakeSheets } from "./support/fake-sheets.js";
import {
  createPostingFixture,
  noteById,
  textUpdate,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { callbackQuery, privateText, tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_960_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_960_000_002, languageCode: "en", username: "owner" });
const SERVICE_ACCOUNT_EMAIL = "service-account@example.test";
const OWNER_MAIN_MENU_SECTIONS = [
  ["new-post", "p|0|new"],
  ["schedule", "sc|0|0"],
  ["notes", "n|0|l.all.0"],
  ["slots", "sl|0|list"],
  ["channels", "ch|0|list.0"],
  ["team", "tm|0|list"],
  ["broadcasts", "bc|0|l.0"],
  ["ai", "ai|0|g"],
  ["import", "im|0|m"],
  ["sheets", "sh|0|l"],
  ["advertisers", "av|0|pg.0"],
  ["statistic", "st|0|h"],
  ["bot", "tn|bot"],
  ["lang", "tn|lang"],
  ["help", "help|0|0"],
] as const;

let i18n: I18n;
let fakeLlm: FakeLlmServer;
let logger: CapturedLogs;
let redis: Redis;
let fixture: PostingFixture | undefined;
let logLines: string[] = [];

function t(key: string, params?: I18nParams): string {
  return i18n.t("en", key, params);
}

function serviceAccountEnv(): string {
  return Buffer.from(
    JSON.stringify({
      client_email: SERVICE_ACCOUNT_EMAIL,
      private_key: "-----BEGIN PRIVATE KEY-----\ndummy-test-key\n-----END PRIVATE KEY-----\n",
    }),
    "utf8",
  ).toString("base64");
}

function requireFixture(): PostingFixture {
  if (!fixture) throw new Error("fixture not started");
  return fixture;
}

async function startFixture(options: { integrations?: boolean } = {}): Promise<PostingFixture> {
  fakeLlm.clear();
  const clock = createManualClock(Date.now());
  if (!options.integrations) {
    fixture = await createPostingFixture({ logger, clock, owner: OWNER, adminId: ADMIN.id });
    return fixture;
  }
  const fakeSheets = createFakeSheets();
  fixture = await createPostingFixture({
    logger,
    clock,
    owner: OWNER,
    adminId: ADMIN.id,
    config: {
      LLM_API_KEY: "test-key",
      LLM_BASE_URL: fakeLlm.url,
      GOOGLE_SERVICE_ACCOUNT_JSON: serviceAccountEnv(),
    },
    overrides: {
      sheetsClientFactory: () => fakeSheets.client,
    },
  });
  return fixture;
}

function privateCalls(fx: PostingFixture) {
  return fx.fake
    .calls({ botId: fx.bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === OWNER.id,
    );
}

function privateTexts(fx: PostingFixture): string[] {
  return privateCalls(fx).map((call) => String(call.params.text));
}

function lastPrivateText(fx: PostingFixture): string {
  return String(privateCalls(fx).at(-1)?.params.text ?? "");
}

function lastPrivateCall(fx: PostingFixture) {
  return privateCalls(fx).at(-1);
}

type RawInlineButton = { text?: unknown; callback_data?: unknown };
type KeyboardButton = { text: string; callbackData?: string };

function keyboardRows(call: { params: Readonly<Record<string, unknown>> } | undefined) {
  const markup = (call?.params.reply_markup ?? {}) as { inline_keyboard?: RawInlineButton[][] };
  return markup.inline_keyboard ?? [];
}

function buttonEntries(
  call: { params: Readonly<Record<string, unknown>> } | undefined,
): KeyboardButton[] {
  return keyboardRows(call)
    .flat()
    .map((button) => ({
      text: String(button.text ?? ""),
      ...(typeof button.callback_data === "string" ? { callbackData: button.callback_data } : {}),
    }));
}

function hasEscapeButton(buttons: readonly KeyboardButton[]): boolean {
  const back = t("common-btn-back");
  const cancel = t("common-btn-cancel");
  return buttons.some(
    (button) =>
      button.callbackData === MAIN_MENU_CALLBACK || button.text === back || button.text === cancel,
  );
}

async function openMainMenu(fx: PostingFixture): Promise<KeyboardButton[]> {
  await sendText("/start");
  return buttonEntries(lastPrivateCall(fx));
}

function mainMenuText(fx: PostingFixture): string {
  return t("tenants-menu-title", { username: fx.bot.username });
}

function conversationKey(fx: PostingFixture): string {
  return `tg:conv:${fx.channel.botId}:${OWNER.id}`;
}

function awaitingInputKey(fx: PostingFixture): string {
  return `tg:await:${fx.channel.botId}:${OWNER.id}`;
}

function answerFor(fx: PostingFixture, callbackQueryId: string) {
  return fx.fake
    .calls({ method: "answerCallbackQuery", botId: fx.bot.id })
    .find((call) => call.params.callback_query_id === callbackQueryId);
}

async function press(data: string): Promise<string> {
  const fx = requireFixture();
  const update = callbackQuery(OWNER, data, { chatId: OWNER.id, messageId: 1 });
  await deliver(fx.env, fx.bot, update);
  return update.callback_query?.id ?? "";
}

async function sendText(text: string): Promise<Update> {
  const fx = requireFixture();
  const update = privateText(OWNER, text);
  await deliver(fx.env, fx.bot, update);
  return update;
}

async function aiJobCount(fx: PostingFixture): Promise<number> {
  const jobs = await fx.posting.integrations.getJobs([
    "waiting",
    "active",
    "delayed",
    "prioritized",
    "completed",
    "failed",
  ]);
  return jobs.filter((job) => job.name === "ai").length;
}

function cancelledMessageCount(fx: PostingFixture): number {
  return privateTexts(fx).filter((text) => text === t("common-cancelled")).length;
}

beforeAll(async () => {
  const silent = createLogger({ level: "silent", version: "test" });
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger: silent });
  fakeLlm = await startFakeLlm();
});

beforeEach(() => {
  logger = captureLogs(logLines);
  redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
});

afterEach(async () => {
  if (fixture) {
    await fixture.close();
    fixture = undefined;
  }
  await closeRedis(redis);
});

afterAll(async () => {
  await fakeLlm.close();
  logLines = [];
});

describe("navigation escape foundation", () => {
  it("1. /cancel closes the channel time zone dialog and ignores the next zone text", async () => {
    const fx = await startFixture();
    const before = (await fx.db().select().from(channels).where(eq(channels.id, fx.channel.id)))[0];
    if (!before) throw new Error("channel missing");

    await press(`ch|${fx.channel.number}|tzm`);
    expect(lastPrivateText(fx)).toBe(t("channels-timezone-ask"));
    expect(await redis.exists(conversationKey(fx))).toBe(1);

    await sendText("/cancel");
    expect(cancelledMessageCount(fx)).toBe(1);
    expect(lastPrivateText(fx)).toBe(mainMenuText(fx));
    expect(await redis.exists(conversationKey(fx))).toBe(0);

    await sendText("Europe/London");
    const [after] = await fx.db().select().from(channels).where(eq(channels.id, fx.channel.id));
    expect(after?.timezone).toBe(before.timezone);
  });

  it("2. /schedule closes the advertiser create dialog without saving an advertiser", async () => {
    const fx = await startFixture();

    await press("av|0|n");
    expect(lastPrivateText(fx)).toBe(t("analytics-ask-adv-name"));
    expect(await redis.exists(conversationKey(fx))).toBe(1);

    await sendText("/schedule");
    expect(lastPrivateText(fx)).toContain(t("posts-plan-title", { channel: fx.channel.title }));
    expect(lastPrivateText(fx)).toContain(t("posts-plan-empty"));
    expect(await redis.exists(conversationKey(fx))).toBe(0);
    const rows = await fx
      .db()
      .select()
      .from(advertisers)
      .where(eq(advertisers.tenantId, fx.channel.tenantId));
    expect(rows).toHaveLength(0);
  });

  it("3. mm|home closes the AI brief dialog and the next text never reaches the LLM", async () => {
    const fx = await startFixture({ integrations: true });

    await press("ai|0|g");
    await press(`ai|${fx.channel.number}|gc`);
    expect(lastPrivateText(fx)).toBe(t("integrations-ai-brief-prompt"));

    await press("mm|home");
    expect(lastPrivateText(fx)).toBe(mainMenuText(fx));
    expect(await redis.exists(conversationKey(fx))).toBe(0);

    await sendText("Write a launch announcement");
    expect(await aiJobCount(fx)).toBe(0);
    expect(fakeLlm.requests).toHaveLength(0);
  });

  it("4. /help closes the AI brief dialog and shows help", async () => {
    const fx = await startFixture({ integrations: true });

    await press("ai|0|g");
    await press(`ai|${fx.channel.number}|gc`);
    expect(lastPrivateText(fx)).toBe(t("integrations-ai-brief-prompt"));

    await sendText("/help");
    expect(lastPrivateText(fx)).toBe(t("tenants-help-text"));
    expect(await redis.exists(conversationKey(fx))).toBe(0);

    await sendText("Write a launch announcement");
    expect(await aiJobCount(fx)).toBe(0);
    expect(fakeLlm.requests).toHaveLength(0);
  });

  it("5. mm|cancel closes the Sheets connect dialog with a toast and opens the main menu", async () => {
    const fx = await startFixture({ integrations: true });

    await press("sh|0|n");
    expect(lastPrivateText(fx)).toBe(
      t("integrations-sheets-instructions", { email: SERVICE_ACCOUNT_EMAIL }),
    );
    expect(await redis.exists(conversationKey(fx))).toBe(1);

    const cancelQueryId = await press("mm|cancel");
    expect(answerFor(fx, cancelQueryId)?.params.text).toBe(t("common-cancelled"));
    expect(lastPrivateText(fx)).toBe(mainMenuText(fx));
    expect(await redis.exists(conversationKey(fx))).toBe(0);
  });

  it("6. a stale button during the time zone dialog is answered and the dialog stays usable", async () => {
    const fx = await startFixture();

    await press(`ch|${fx.channel.number}|tzm`);
    const staleQueryId = await press(`ch|${fx.channel.number}|card`);
    expect(answerFor(fx, staleQueryId)?.params.text).toBe(t("common-dialog-active"));
    expect(await redis.exists(conversationKey(fx))).toBe(1);

    await sendText("Asia/Tokyo");
    expect(lastPrivateText(fx)).toBe(t("channels-timezone-saved"));
    const [stored] = await fx.db().select().from(channels).where(eq(channels.id, fx.channel.id));
    expect(stored?.timezone).toBe("Asia/Tokyo");
  });

  it("7. /cancel clears the token rotation wait without a rotation attempt", async () => {
    const fx = await startFixture();

    await press("tn|tok");
    expect(lastPrivateText(fx)).toBe(t("tenants-updatebot-ask"));
    expect(await redis.exists(awaitingInputKey(fx))).toBe(1);

    await sendText("/cancel");
    expect(await redis.exists(awaitingInputKey(fx))).toBe(0);
    expect(cancelledMessageCount(fx)).toBe(1);
    expect(lastPrivateText(fx)).toBe(mainMenuText(fx));
    expect(fx.fake.calls({ method: "deleteMessage", botId: fx.bot.id })).toHaveLength(0);
    expect(privateTexts(fx)).not.toContain(t("tenants-token-rotated"));
  });

  it("8. /cancel leaves posts edit mode, so the next text becomes a new draft", async () => {
    const fx = await startFixture();
    const original = await fx.draftFrom(OWNER, textUpdate(OWNER, "Original navigation text"));

    await press(`p|${original.number}|edit`);
    expect(lastPrivateText(fx)).toBe(t("posts-edit-prompt", { number: original.number }));

    await sendText("/cancel");
    expect(cancelledMessageCount(fx)).toBe(1);
    expect(lastPrivateText(fx)).toBe(mainMenuText(fx));
    expect(await fx.db().select().from(posts)).toHaveLength(1);

    const fresh = await fx.draftFrom(OWNER, textUpdate(OWNER, "Fresh navigation draft"));
    expect(fresh.id).not.toBe(original.id);
    expect(fresh.status).toBe("draft");
    expect((await noteById(fx.db(), fresh.noteId ?? "")).content.text).toBe(
      "Fresh navigation draft",
    );
    expect((await noteById(fx.db(), original.noteId ?? "")).content.text).toBe(
      "Original navigation text",
    );
    expect(await fx.db().select().from(posts)).toHaveLength(2);
  });

  it("9. an unknown callback outside any dialog is answered as expired", async () => {
    const fx = await startFixture();

    const queryId = await press("zz|0|x");
    expect(answerFor(fx, queryId)?.params.text).toBe(t("common-error-expired"));
  });

  it("10. /cancel after broadcast content discards the draft and sends one cancellation", async () => {
    const fx = await startFixture();

    await press("bc|0|n");
    expect(lastPrivateText(fx)).toBe(t("audience-broadcast-send-content"));
    await sendText("Broadcast navigation content");
    const draft = await waitFor(async () => {
      const rows = await fx
        .db()
        .select()
        .from(broadcasts)
        .where(eq(broadcasts.tenantId, fx.channel.tenantId));
      return rows[0] ?? null;
    });
    expect(draft.status).toBe("draft");

    await sendText("/cancel");
    expect(cancelledMessageCount(fx)).toBe(1);
    expect(lastPrivateText(fx)).toBe(mainMenuText(fx));
    expect(await redis.exists(conversationKey(fx))).toBe(0);
    const rows = await fx
      .db()
      .select()
      .from(broadcasts)
      .where(eq(broadcasts.tenantId, fx.channel.tenantId));
    expect(rows).toHaveLength(0);
  });

  it("11. the owner main menu exposes the expected section table", async () => {
    const fx = await startFixture({ integrations: true });

    const buttons = await openMainMenu(fx);
    expect(buttons.map((button) => button.callbackData)).toEqual(
      OWNER_MAIN_MENU_SECTIONS.map(([, callback]) => callback),
    );
  });

  it.each(OWNER_MAIN_MENU_SECTIONS)(
    "12. main-menu section %s lands on a non-empty keyboard with a way back",
    async (_section, callback) => {
      const fx = await startFixture({ integrations: true });
      const menuButtons = await openMainMenu(fx);
      expect(menuButtons.map((button) => button.callbackData)).toContain(callback);

      await press(callback);
      const screen = lastPrivateCall(fx);
      expect(keyboardRows(screen).length).toBeGreaterThan(0);
      expect(hasEscapeButton(buttonEntries(screen))).toBe(true);
    },
  );

  it("13. /cancel opens the full main menu for an owner and skips it for a stranger", async () => {
    const fx = await startFixture();

    await sendText("/cancel");
    const ownerScreen = lastPrivateCall(fx);
    expect(ownerScreen?.params.text).toBe(mainMenuText(fx));
    expect(buttonEntries(ownerScreen).map((button) => button.callbackData)).toContain(
      "ch|0|list.0",
    );

    const stranger = {
      id: 999_888_777,
      is_bot: false,
      first_name: "Stranger",
      language_code: "en",
    };
    await deliver(fx.env, fx.bot, privateText(stranger, "/cancel"));
    const strangerTexts = fx.fake
      .calls({ method: "sendMessage", botId: fx.bot.id })
      .filter((call) => Number(call.params.chat_id) === stranger.id)
      .map((call) => String(call.params.text ?? ""));
    expect(strangerTexts).toEqual([t("common-cancelled")]);
  });
});
