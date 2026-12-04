import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Job } from "bullmq";
import { desc, eq } from "drizzle-orm";
import type { Message, Update, User } from "grammy/types";
import type { Redis } from "ioredis";
import { DateTime } from "luxon";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createI18n,
  LOCALES_DIR,
  type I18n,
  type I18nParams,
} from "../src/infrastructure/i18n/index.js";
import { createLogger } from "../src/infrastructure/logger/index.js";
import { closeRedis, createRedisConnection } from "../src/infrastructure/queue/index.js";
import {
  calendarLinks,
  sheetLinks,
  type CalendarLinkRow,
  type SheetLinkRow,
} from "../src/modules/integrations/schema.js";
import type { PostContentJson } from "../src/modules/posts/index.js";
import { notes, posts, type PostRow } from "../src/modules/posts/schema.js";
import { createManualClock, type ManualClock } from "../src/shared/index.js";
import { captureLogs, TEST_REDIS_URL, type CapturedLogs } from "./setup/services.js";
import {
  botTexts,
  lastButtons,
  pressButton,
  sendPrivateMessage,
} from "./support/channel-fixtures.js";
import { createFakeCalendar, type FakeCalendarClient } from "./support/fake-calendar.js";
import { startFakeLlm, type FakeLlmServer } from "./support/fake-llm.js";
import {
  createFakeNotion,
  notionBlock,
  notionRich,
  type FakeNotion,
} from "./support/fake-notion.js";
import { createFakeSheets, type FakeSheets } from "./support/fake-sheets.js";
import {
  createPostingFixture,
  finishJob,
  noteById,
  photoUpdate,
  textUpdate,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { privateText, tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_900_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_900_000_002, languageCode: "ru", username: "owner" });
const LOCALE = "ru";
const BRIEF_SECRET = "BRIEF-FIXTURE-never-in-logs";
const NOTION_TOKEN = "ntn_fixture_secret_never_in_logs";
const INVALID_NOTION_TOKEN = "ntn_fixture_invalid";
const LLM_OUTPUT_MARKER = "LLM-OUTPUT-FIXTURE";
const ARCHIVE_SECRET_TEXT = "ARCHIVE-SECRET-TEXT-FIXTURE";
const CALENDAR_ID = "team@group.calendar.google.com";
const SHEET_ID = "sheet_integration_test_1";
const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`;
const NOTION_PAGE_ID = "11111111-2222-4333-8444-555555555555";
const EXPORT_PATH = fileURLToPath(
  new URL("./fixtures/integrations/telegram-export.json", import.meta.url),
);

let i18n: I18n;
let fakeLlm: FakeLlmServer;
let logger: CapturedLogs;
let clock: ManualClock;
let fx: PostingFixture | undefined;
let fakeSheets: FakeSheets;
let fakeCalendar: FakeCalendarClient;
let fakeNotion: FakeNotion;
let redis: Redis;
let logLines: string[] = [];
let nextDocumentUpdate = 800_000;

function t(key: string, params?: I18nParams): string {
  return i18n.t(LOCALE, key, params);
}

function serviceAccountEnv(): string {
  return Buffer.from(
    JSON.stringify({
      client_email: "service-account@example.test",
      private_key: "-----BEGIN PRIVATE KEY-----\ndummy-test-key\n-----END PRIVATE KEY-----\n",
    }),
    "utf8",
  ).toString("base64");
}

function content(text: string): PostContentJson {
  return {
    version: 1,
    text,
    entities: [],
    media: [],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [], mediaGroupId: null },
  };
}

function requireFixture(): PostingFixture {
  if (!fx) throw new Error("fixture not started");
  return fx;
}

async function startEnabled(config: NodeJS.ProcessEnv = {}): Promise<PostingFixture> {
  fakeLlm.clear();
  fakeSheets = createFakeSheets();
  fakeCalendar = createFakeCalendar();
  fakeNotion = createFakeNotion([NOTION_TOKEN]);
  fakeSheets.addSpreadsheet({ id: SHEET_ID, title: "Content plan fixture" });
  fakeCalendar.addCalendar({ id: CALENDAR_ID, summary: "Публикации", timeZone: "Europe/Moscow" });
  clock = createManualClock(Date.now());
  fx = await createPostingFixture({
    logger,
    clock,
    owner: OWNER,
    adminId: ADMIN.id,
    config: {
      LLM_API_KEY: "test-key",
      LLM_BASE_URL: fakeLlm.url,
      GOOGLE_SERVICE_ACCOUNT_JSON: serviceAccountEnv(),
      ...config,
    },
    overrides: {
      sheetsClientFactory: () => fakeSheets.client,
      calendarClientFactory: () => fakeCalendar.client,
      notionReaderFactory: fakeNotion.factory,
    },
  });
  return fx;
}

async function startDisabled(): Promise<PostingFixture> {
  fakeLlm.clear();
  fakeSheets = createFakeSheets();
  fakeCalendar = createFakeCalendar();
  fakeNotion = createFakeNotion([NOTION_TOKEN]);
  clock = createManualClock(Date.now());
  fx = await createPostingFixture({
    logger,
    clock,
    owner: OWNER,
    adminId: ADMIN.id,
    overrides: {
      sheetsClientFactory: () => fakeSheets.client,
      calendarClientFactory: () => fakeCalendar.client,
      notionReaderFactory: fakeNotion.factory,
    },
  });
  return fx;
}

async function press(data: string): Promise<void> {
  const fixture = requireFixture();
  await pressButton(fixture.env, fixture.bot, OWNER, data);
}

async function sendText(text: string): Promise<Update> {
  const fixture = requireFixture();
  const update = privateText(OWNER, text);
  await fixture.env.fake.deliverWebhook(fixture.bot.id, update, {
    baseUrl: fixture.env.app.address,
  });
  return update;
}

async function sendRememberedText(text: string): Promise<Update> {
  const fixture = requireFixture();
  const update = privateText(OWNER, text);
  fixture.fake.rememberMessage(OWNER.id, update.message?.message_id ?? 0);
  await fixture.env.fake.deliverWebhook(fixture.bot.id, update, {
    baseUrl: fixture.env.app.address,
  });
  return update;
}

function db() {
  return requireFixture().db();
}

function calls(method: string) {
  const fixture = requireFixture();
  return fixture.fake.calls({ botId: fixture.bot.id, method });
}

function buttonEntries(call: { params: Readonly<Record<string, unknown>> } | undefined) {
  const markup = (call?.params.reply_markup ?? {}) as {
    inline_keyboard?: { text?: string; callback_data?: string }[][];
  };
  return (markup.inline_keyboard ?? [])
    .flat()
    .flatMap((button) =>
      button.callback_data ? [{ text: button.text ?? "", callbackData: button.callback_data }] : [],
    );
}

function lastTextOrEdit() {
  const fixture = requireFixture();
  return fixture.fake
    .calls({ botId: fixture.bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === OWNER.id,
    )
    .at(-1);
}

function callbackTexts(method = "answerCallbackQuery"): string[] {
  return calls(method).flatMap((call) =>
    typeof call.params.text === "string" ? [call.params.text] : [],
  );
}

async function chooseChannel(post: PostRow): Promise<void> {
  const fixture = requireFixture();
  await press(`p|${post.number}|ch`);
  await press(`p|${post.number}|chs.${fixture.channel.number}`);
}

function tomorrow(): string {
  const fixture = requireFixture();
  return DateTime.fromMillis(clock.nowMs(), { zone: fixture.channel.timezone })
    .plus({ days: 1 })
    .toFormat("yyyyLLdd");
}

async function scheduleTomorrow(post: PostRow, time: string): Promise<Date> {
  const fixture = requireFixture();
  const day = tomorrow();
  await press(`p|${post.number}|sch`);
  await press(`p|${post.number}|d.${day}`);
  await press(`p|${post.number}|t.${day}.${time}`);
  return DateTime.fromFormat(`${day}${time}`, "yyyyLLddHHmm", {
    zone: fixture.channel.timezone,
  }).toJSDate();
}

async function createScheduledPost(
  text: string,
  time = "1100",
): Promise<{ post: PostRow; at: Date }> {
  const fixture = requireFixture();
  const post = await fixture.draftFrom(OWNER, textUpdate(OWNER, text));
  await chooseChannel(post);
  const at = await scheduleTomorrow(post, time);
  return { post, at };
}

type IntegrationJobData = Record<string, unknown>;

async function findIntegrationJob(
  name: string,
  predicate: (data: IntegrationJobData) => boolean = () => true,
): Promise<Job> {
  const fixture = requireFixture();
  return waitFor(async () => {
    const jobs = await fixture.posting.integrations.getJobs([
      "waiting",
      "active",
      "delayed",
      "prioritized",
      "completed",
      "failed",
    ]);
    return (
      jobs.find((job) => job.name === name && predicate(job.data as IntegrationJobData)) ?? null
    );
  });
}

async function finishIntegrationJob(
  name: string,
  predicate: (data: IntegrationJobData) => boolean = () => true,
  timeoutMs = 12_000,
): Promise<unknown> {
  const fixture = requireFixture();
  const job = await findIntegrationJob(name, predicate);
  if ((await job.getState()) === "delayed") await job.promote();
  try {
    return await job.waitUntilFinished(fixture.posting.integrationsEvents, timeoutMs);
  } catch (error) {
    const fresh = await fixture.posting.integrations.getJob(job.id ?? "");
    throw new Error(
      `integration job ${name}/${job.id} did not finish: ${fresh?.failedReason ?? String(error)}`,
      { cause: error },
    );
  }
}

async function finishSheetsSync(linkId: string): Promise<unknown> {
  const fixture = requireFixture();
  return finishJob(
    fixture.posting.integrations,
    fixture.posting.integrationsEvents,
    `sheets-sync-${linkId}`,
  );
}

async function finishCalendarLinkSync(linkId: string): Promise<unknown> {
  const fixture = requireFixture();
  return finishJob(
    fixture.posting.integrations,
    fixture.posting.integrationsEvents,
    `calendar-link-${linkId}`,
  );
}

async function finishCalendarPostSync(postId: string): Promise<unknown> {
  const fixture = requireFixture();
  return finishJob(
    fixture.posting.integrations,
    fixture.posting.integrationsEvents,
    `calendar-post-${postId}`,
  );
}

async function connectCalendar(): Promise<CalendarLinkRow> {
  const fixture = requireFixture();
  await press(`gc|${fixture.channel.number}|v`);
  await press(`gc|${fixture.channel.number}|n`);
  await sendText(CALENDAR_ID);
  const link = await waitFor(async () => {
    const rows = await db()
      .select()
      .from(calendarLinks)
      .where(eq(calendarLinks.channelId, fixture.channel.id));
    return rows[0] ?? null;
  });
  await finishCalendarLinkSync(link.id);
  return link;
}

async function connectSheet(detail: "d.b" | "d.t" | "d.n" = "d.t"): Promise<SheetLinkRow> {
  const fixture = requireFixture();
  await press("sh|0|n");
  await sendText(SHEET_URL);
  await press(`sh|0|c.${fixture.channel.number}`);
  await press(`sh|0|${detail}`);
  const link = await waitFor(async () => {
    const rows = await db()
      .select()
      .from(sheetLinks)
      .where(eq(sheetLinks.tenantId, fixture.channel.tenantId));
    return rows[0] ?? null;
  });
  await finishSheetsSync(link.id);
  return link;
}

async function seedPublishedExamples(count: number): Promise<void> {
  const fixture = requireFixture();
  for (let index = 1; index <= count; index += 1) {
    const text = `Style example ${index}: concise channel voice`;
    const [note] = await db()
      .insert(notes)
      .values({
        tenantId: fixture.channel.tenantId,
        number: 100 + index,
        kind: "draft",
        title: null,
        content: content(text),
        source: "telegram",
        createdBy: OWNER.id,
      })
      .returning();
    if (!note) throw new Error("example note insert failed");
    await db()
      .insert(posts)
      .values({
        tenantId: fixture.channel.tenantId,
        number: 100 + index,
        noteId: note.id,
        channelId: fixture.channel.id,
        kind: "regular",
        status: "published",
        publishAt: new Date(clock.nowMs() - index * 60_000),
        publishedAt: new Date(clock.nowMs() - index * 60_000),
        editorTelegramUserId: OWNER.id,
        options: {},
      });
  }
}

function documentUpdate(
  user: User,
  input: { fileId: string; fileName: string; fileSize: number },
): Update {
  nextDocumentUpdate += 1;
  return {
    update_id: nextDocumentUpdate,
    message: {
      message_id: nextDocumentUpdate,
      date: Math.floor(Date.now() / 1000),
      chat: { id: user.id, type: "private", first_name: user.first_name },
      from: user,
      document: {
        file_id: input.fileId,
        file_unique_id: `uniq-${input.fileId}`,
        file_name: input.fileName,
        file_size: input.fileSize,
        mime_type: "application/json",
      },
    } as unknown as Message,
  } as Update;
}

async function runArchiveImport(fileId: string): Promise<Record<string, unknown>> {
  const fixture = requireFixture();
  const raw = await readFile(EXPORT_PATH);
  fixture.fake.addFile(fileId, { content: raw, fileSize: raw.length });
  await press("im|0|a");
  const senderChoiceEdits = () =>
    calls("editMessageText").filter((call) =>
      JSON.stringify(call.params.reply_markup ?? {}).includes("im|0|s."),
    ).length;
  const editsBeforeUpload = senderChoiceEdits();
  const document = documentUpdate(OWNER, {
    fileId,
    fileName: "result.json",
    fileSize: raw.length,
  });
  await fixture.env.fake.deliverWebhook(fixture.bot.id, document, {
    baseUrl: fixture.env.app.address,
  });
  await waitFor(async () => (senderChoiceEdits() > editsBeforeUpload ? true : null));
  await press("im|0|s.0");
  return (await finishIntegrationJob("archive-import")) as Record<string, unknown>;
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
  if (fx) {
    await fx.close();
    fx = undefined;
  }
  await closeRedis(redis);
  expect(fakeLlm.unexpected).toEqual([]);
});

afterAll(async () => {
  await fakeLlm.close();
  logLines = [];
});

describe("integrations", () => {
  it("1. disabled integrations are hidden and make no external calls", async () => {
    const fixture = await startDisabled();

    await sendPrivateMessage(fixture.env, fixture.bot, OWNER, "/start");
    const menuButtons = buttonEntries(lastTextOrEdit());
    expect(menuButtons.some((button) => button.callbackData === "ai|0|g")).toBe(false);
    expect(menuButtons.some((button) => button.callbackData === "sh|0|l")).toBe(false);

    const post = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Draft without AI"));
    const draftButtons = buttonEntries(lastTextOrEdit());
    expect(
      draftButtons.some((button) => button.callbackData.startsWith(`ai|${post.number}|`)),
    ).toBe(false);

    await sendPrivateMessage(fixture.env, fixture.bot, OWNER, "/sheets");
    expect(botTexts(fixture.env, fixture.bot, OWNER).at(-1)).toBe(
      t("integrations-sheets-disabled"),
    );

    await press(`ch|${fixture.channel.number}|card`);
    expect(lastButtons(fixture.env, fixture.bot, OWNER)).not.toContain(
      `gc|${fixture.channel.number}|v`,
    );
    expect(fakeSheets.calls).toEqual([]);
    expect(fakeCalendar.calls).toEqual([]);
    expect(fakeLlm.requests).toEqual([]);
  });

  it("2. AI shorten applies a proposal and keeps media", async () => {
    const fixture = await startEnabled();
    const caption = `Long caption ${"x".repeat(1500)}`;
    const post = await fixture.draftFrom(OWNER, photoUpdate(OWNER, { caption }));
    fakeLlm.script({ content: `<b>Shortened</b> ${LLM_OUTPUT_MARKER}` });

    await press(`ai|${post.number}|sl.1000`);
    await finishIntegrationJob("ai", (data) => data.op === "shorten" && data.postId === post.id);

    expect(fakeLlm.requests).toHaveLength(1);
    const body = fakeLlm.requests[0]?.body ?? {};
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.user_id).toBe(fixture.channel.tenantId);
    const proposal = lastTextOrEdit();
    expect(String(proposal?.params.text ?? "")).toContain(`Shortened ${LLM_OUTPUT_MARKER}`);
    expect(
      buttonEntries(proposal).some((button) => button.callbackData === `ai|${post.number}|ok`),
    ).toBe(true);

    await press(`ai|${post.number}|ok`);
    const loaded = await noteById(db(), post.noteId ?? "");
    expect(loaded.content.text.length).toBeLessThanOrEqual(1000);
    expect(loaded.content.text).toBe(`Shortened ${LLM_OUTPUT_MARKER}`);
    expect(loaded.content.media).toHaveLength(1);
    expect(loaded.content.entities).toEqual([{ type: "bold", offset: 0, length: 9 }]);
  });

  it("3. AI retries a blank reply, then a 429 is shown and refunded", async () => {
    const fixture = await startEnabled();
    const post = await fixture.draftFrom(OWNER, textUpdate(OWNER, `${"x".repeat(1400)}`));
    fakeLlm.script({ content: "" });
    fakeLlm.script({ content: `Recovered ${LLM_OUTPUT_MARKER}` });

    await press(`ai|${post.number}|sl.1000`);
    await finishIntegrationJob("ai", (data) => data.op === "shorten" && data.postId === post.id);
    expect(fakeLlm.requests).toHaveLength(2);
    expect(String(lastTextOrEdit()?.params.text ?? "")).toContain(`Recovered ${LLM_OUTPUT_MARKER}`);

    const quotaKey = `llm:quota:${fixture.channel.tenantId}:${OWNER.id}:${new Date(clock.nowMs())
      .toISOString()
      .slice(0, 10)
      .replaceAll("-", "")}`;
    expect(await redis.get(quotaKey)).toBe("1");

    fixture.fake.clearCalls();
    fakeLlm.script({ status: 429 });
    await press(`ai|${post.number}|h`);
    const result = (await finishIntegrationJob(
      "ai",
      (data) => data.op === "headlines" && data.postId === post.id,
    )) as { failed?: string };
    expect(result.failed).toBe("llm_rate_limited");
    const texts = calls("editMessageText").map((call) => String(call.params.text));
    expect(texts).toContain(t("integrations-ai-error-rate-limited"));
    expect(await redis.get(quotaKey)).toBe("1");
  });

  it("4. AI headlines offer five variants and the chosen one becomes bold", async () => {
    const fixture = await startEnabled();
    const post = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Original post body"));
    const headlines = [
      "First headline",
      `Second ${LLM_OUTPUT_MARKER}`,
      "Third headline",
      "Fourth headline",
      "Fifth headline",
    ];
    fakeLlm.script({ content: JSON.stringify({ headlines }) });

    await press(`ai|${post.number}|h`);
    await finishIntegrationJob("ai", (data) => data.op === "headlines" && data.postId === post.id);
    const proposal = lastTextOrEdit();
    for (const index of [0, 1, 2, 3, 4]) {
      expect(
        buttonEntries(proposal).some(
          (button) => button.callbackData === `ai|${post.number}|hp.${index}`,
        ),
      ).toBe(true);
    }

    await press(`ai|${post.number}|hp.1`);
    const loaded = await noteById(db(), post.noteId ?? "");
    expect(loaded.content.text.startsWith(`${headlines[1]}\n\nOriginal post body`)).toBe(true);
    expect(loaded.content.entities[0]).toEqual({
      type: "bold",
      offset: 0,
      length: headlines[1]?.length ?? 0,
    });
  });

  it("5. AI generate creates an ai draft and sends at most five style examples", async () => {
    const fixture = await startEnabled();
    await seedPublishedExamples(6);
    fakeLlm.script({ content: `<b>Generated</b> post ${LLM_OUTPUT_MARKER}` });

    await press("ai|0|g");
    await press(`ai|${fixture.channel.number}|gc`);
    await sendText(BRIEF_SECRET);
    await finishIntegrationJob("ai", (data) => data.op === "generate");

    const body = fakeLlm.requests[0]?.body ?? {};
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const userPrompt = String((messages[1] as { content?: unknown } | undefined)?.content ?? "");
    expect(userPrompt).toContain(BRIEF_SECRET);
    expect((userPrompt.match(/Example \d+:/g) ?? []).length).toBe(5);
    expect(userPrompt).toContain("Style example 1");
    expect(userPrompt).not.toContain("Style example 6");

    const [draft] = await db().select().from(posts).where(eq(posts.status, "draft"));
    expect(draft).toBeDefined();
    const note = await noteById(db(), draft?.noteId ?? "");
    expect(note.source).toBe("ai");
    expect(note.content.text).toBe(`Generated post ${LLM_OUTPUT_MARKER}`);
    const previewTexts = calls("sendMessage").map((call) => String(call.params.text));
    expect(previewTexts).toContain(`Generated post ${LLM_OUTPUT_MARKER}`);
  });

  it("6. LLM_DAILY_LIMIT=2 refuses the third request before any LLM call", async () => {
    const fixture = await startEnabled({ LLM_DAILY_LIMIT: "2" });
    const post = await fixture.draftFrom(OWNER, textUpdate(OWNER, `${"y".repeat(1300)}`));
    fakeLlm.script({ content: `First ${LLM_OUTPUT_MARKER}` });
    fakeLlm.script({
      content: JSON.stringify({ headlines: ["one", "two", "three", "four", "five"] }),
    });

    await press(`ai|${post.number}|sl.1000`);
    await finishIntegrationJob("ai", (data) => data.op === "shorten" && data.postId === post.id);
    await press(`ai|${post.number}|h`);
    await finishIntegrationJob("ai", (data) => data.op === "headlines" && data.postId === post.id);
    expect(fakeLlm.requests).toHaveLength(2);

    fixture.fake.clearCalls();
    await press(`ai|${post.number}|h`);
    expect(callbackTexts()).toContain(t("integrations-ai-quota-exceeded", { limit: 2 }));
    expect(fakeLlm.requests).toHaveLength(2);
  });

  it("7. Google Calendar syncs, moves and deletes only tgap events, then reports 403 once", async () => {
    const fixture = await startEnabled();
    const orphanStart = new Date(clock.nowMs() + 2 * 24 * 60 * 60 * 1000);
    fakeCalendar.seedEvent(CALENDAR_ID, {
      id: "tgaporphan000000000000000000000000",
      start: orphanStart,
      own: true,
    });
    fakeCalendar.seedEvent(CALENDAR_ID, { id: "hand-made-event", start: orphanStart, own: false });

    const link = await connectCalendar();
    expect(link.calendarId).toBe(CALENDAR_ID);
    expect(fakeCalendar.event(CALENDAR_ID, "tgaporphan000000000000000000000000")).toBeUndefined();
    expect(fakeCalendar.event(CALENDAR_ID, "hand-made-event")).toBeDefined();

    fakeCalendar.clearCalls();
    const { post, at } = await createScheduledPost("Calendar post", "1100");
    await finishCalendarPostSync(post.id);
    const eventId = `tgap${post.id.replaceAll("-", "")}`;
    const writes = fakeCalendar.calls.filter(
      (call) =>
        (call.method === "events.insert" || call.method === "events.update") &&
        call.eventId === eventId,
    );
    expect(writes).toHaveLength(1);
    const event = writes[0]?.event;
    expect(event?.summary).toBe("ПОСТ");
    expect(event && Object.keys(event).sort()).toEqual([
      "end",
      "extendedProperties",
      "start",
      "summary",
      "transparency",
    ]);
    expect(event?.start).toEqual({
      dateTime: DateTime.fromJSDate(at)
        .setZone(fixture.channel.timezone)
        .toISO({ includeOffset: false, suppressMilliseconds: true }),
      timeZone: fixture.channel.timezone,
    });
    expect(event).not.toHaveProperty("description");

    const movedAt = await scheduleTomorrow(post, "1800");
    await finishCalendarPostSync(post.id);
    const moved = fakeCalendar.event(CALENDAR_ID, eventId)?.body;
    expect(moved?.start.dateTime).toBe(
      DateTime.fromJSDate(movedAt)
        .setZone(fixture.channel.timezone)
        .toISO({ includeOffset: false, suppressMilliseconds: true }),
    );
    expect(
      fakeCalendar.calls.filter(
        (call) =>
          (call.method === "events.insert" || call.method === "events.update") &&
          call.eventId === eventId,
      ),
    ).toHaveLength(2);

    await press(`p|${post.number}|cx`);
    await press(`p|${post.number}|cxok`);
    await finishCalendarPostSync(post.id);
    expect(fakeCalendar.event(CALENDAR_ID, eventId)).toBeUndefined();
    expect(
      fakeCalendar.calls.some(
        (call) => call.method === "events.delete" && call.eventId === eventId,
      ),
    ).toBe(true);
    expect(fakeCalendar.event(CALENDAR_ID, "hand-made-event")).toBeDefined();

    fakeCalendar.setMode(CALENDAR_ID, "forbidden");
    fixture.fake.clearCalls();
    await press(`gc|${fixture.channel.number}|s`);
    const firstFailure = (await finishCalendarLinkSync(link.id)) as {
      failed?: string;
      retry?: boolean;
    };
    expect(firstFailure).toEqual({ failed: "gcal_forbidden", retry: false });
    const failureText = t("integrations-gcal-sync-failed", { title: "Публикации" });
    expect(
      botTexts(fixture.env, fixture.bot, OWNER).filter((text) => text === failureText),
    ).toHaveLength(1);
    const [storedLink] = await db()
      .select()
      .from(calendarLinks)
      .where(eq(calendarLinks.id, link.id));
    expect(storedLink?.lastError).toBe("gcal_forbidden");

    await press(`gc|${fixture.channel.number}|v`);
    expect(String(lastTextOrEdit()?.params.text ?? "")).toBe(
      t("integrations-gcal-status-error", {
        title: "Публикации",
        email: "service-account@example.test",
      }),
    );

    await press(`gc|${fixture.channel.number}|s`);
    await finishCalendarLinkSync(link.id);
    expect(
      botTexts(fixture.env, fixture.bot, OWNER).filter((text) => text === failureText),
    ).toHaveLength(1);
  });

  it("8. Sheets connect verifies, creates the tab and writes header plus rows", async () => {
    await startEnabled();
    await createScheduledPost("Sheet row post", "1100");

    const link = await connectSheet("d.t");
    expect(link.spreadsheetId).toBe(SHEET_ID);
    expect(fakeSheets.tabExists(SHEET_ID, "Контент-план")).toBe(true);
    expect(fakeSheets.calls.map((call) => call.method)).toEqual([
      "getSpreadsheet",
      "addSheet",
      "getSpreadsheet",
      "clearRange",
      "writeRange",
    ]);

    const values = fakeSheets.values(SHEET_ID, "Контент-план");
    expect(values[0]).toEqual(t("integrations-sheets-header").split("|"));
    expect(values).toHaveLength(2);
    expect(values[1]?.[2]).toBe("Main");
    expect(values[1]?.[3]).toBe(t("integrations-sheets-type-regular"));
    expect(values[1]?.[4]).toBe(t("integrations-sheets-status-scheduled"));
  });

  it("9. five reschedules debounce to one sheets job and one rewritten plan", async () => {
    await startEnabled();
    const { post } = await createScheduledPost("Debounce post", "1100");
    const link = await connectSheet("d.t");
    fakeSheets.clearCalls();

    for (const time of ["1200", "1300", "1400", "1500", "1600"]) {
      await scheduleTomorrow(post, time);
    }
    const fixture = requireFixture();
    const pending = (
      await fixture.posting.integrations.getJobs(["delayed", "waiting", "active"])
    ).filter((job) => job.name === "sheets-sync");
    expect(pending).toHaveLength(1);
    expect(pending[0]?.id).toBe(`sheets-sync-${link.id}`);
    expect(await pending[0]?.getState()).toBe("delayed");

    await finishSheetsSync(link.id);
    const writes = fakeSheets.calls.filter((call) => call.method === "writeRange");
    expect(writes).toHaveLength(1);
    const rows = writes[0]?.rows ?? [];
    expect(rows).toHaveLength(2);
    expect(rows[1]?.[1]).toBe("16:00");
  });

  it("10. sheets forbidden marks the link, notifies once and does not retry", async () => {
    const fixture = await startEnabled();
    const link = await connectSheet("d.t");
    fakeSheets.setMode(SHEET_ID, "forbidden");
    fixture.fake.clearCalls();

    await press(`sh|${link.number}|s`);
    const first = (await finishSheetsSync(link.id)) as { failed?: string; retry?: boolean };
    expect(first).toEqual({ failed: "sheets_forbidden", retry: false });
    const failureText = t("integrations-sheets-sync-failed", { title: "Content plan fixture" });
    expect(
      botTexts(fixture.env, fixture.bot, OWNER).filter((text) => text === failureText),
    ).toHaveLength(1);
    const [stored] = await db().select().from(sheetLinks).where(eq(sheetLinks.id, link.id));
    expect(stored?.lastError).toBe("sheets_forbidden");

    await press(`sh|${link.number}|s`);
    await finishSheetsSync(link.id);
    expect(
      botTexts(fixture.env, fixture.bot, OWNER).filter((text) => text === failureText),
    ).toHaveLength(1);
  });

  it("11. Notion token is deleted, a page becomes a note and images are re-hosted", async () => {
    const fixture = await startEnabled();
    fakeNotion.addPage({
      id: NOTION_PAGE_ID,
      title: "Imported page",
      blocks: [
        notionBlock("b1", "heading_1", [notionRich("Heading")]),
        notionBlock("b2", "bulleted_list_item", [notionRich("First item")]),
        notionBlock("b3", "numbered_list_item", [notionRich("Numbered item")]),
        notionBlock("b4", "image", [], { imageUrl: `${fakeLlm.url}/img/1.png` }),
        notionBlock("b5", "image", [], { imageUrl: `${fakeLlm.url}/img/2.png` }),
      ],
    });

    await press("im|0|n");
    const invalid = await sendRememberedText(INVALID_NOTION_TOKEN);
    expect(
      calls("deleteMessage").some(
        (call) => Number(call.params.message_id) === invalid.message?.message_id,
      ),
    ).toBe(true);
    expect(botTexts(fixture.env, fixture.bot, OWNER)).toContain(
      t("integrations-notion-token-invalid"),
    );

    const valid = await sendRememberedText(NOTION_TOKEN);
    expect(
      calls("deleteMessage").some(
        (call) => Number(call.params.message_id) === valid.message?.message_id,
      ),
    ).toBe(true);
    expect(botTexts(fixture.env, fixture.bot, OWNER)).toContain(
      t("integrations-notion-token-saved"),
    );

    fixture.fake.clearCalls();
    await sendText(NOTION_PAGE_ID);
    const result = (await finishIntegrationJob("notion-import")) as {
      noteNumber?: number;
      images?: number;
    };
    expect(result.images).toBe(2);

    const noteRows = await db().select().from(notes).orderBy(desc(notes.number));
    const note = noteRows.find((row) => row.source === "notion");
    expect(note).toBeDefined();
    expect(note?.content.text).toContain("Heading");
    expect(note?.content.text).toContain("• First item");
    expect(note?.content.text).toContain("1. Numbered item");
    expect(note?.content.entities).toContainEqual({
      type: "bold",
      offset: 0,
      length: "Heading".length,
    });
    expect(note?.content.media).toHaveLength(2);

    const uploads = calls("sendPhoto");
    expect(uploads).toHaveLength(2);
    expect(uploads.every((call) => call.params.disable_notification === true)).toBe(true);
    expect(calls("deleteMessage")).toHaveLength(2);
  });

  it("12. Telegram archive import creates five notes, then only duplicates on re-import", async () => {
    const fixture = await startEnabled();
    const first = await runArchiveImport("archive-first");
    expect(first).toMatchObject({
      completed: true,
      imported: 5,
      duplicates: 0,
      emptySkipped: 1,
      serviceSkipped: 1,
      missingMedia: 1,
    });

    let importedNotes = await db().select().from(notes).where(eq(notes.kind, "imported"));
    expect(importedNotes).toHaveLength(5);
    expect(importedNotes.some((note) => note.title?.startsWith("[без медиа]"))).toBe(true);
    expect(importedNotes.some((note) => note.content.text.includes(ARCHIVE_SECRET_TEXT))).toBe(
      true,
    );
    expect(
      importedNotes.some((note) =>
        note.content.entities.some((entity) => entity.type === "text_link"),
      ),
    ).toBe(true);
    expect(
      importedNotes.some((note) => note.content.entities.some((entity) => entity.type === "bold")),
    ).toBe(true);

    const second = await runArchiveImport("archive-second");
    expect(second).toMatchObject({ completed: true, imported: 0, duplicates: 5 });
    importedNotes = await db().select().from(notes).where(eq(notes.kind, "imported"));
    expect(importedNotes).toHaveLength(5);

    const importsDir = path.join(fixture.mediaDir, "imports");
    const leftBehind = await readdir(importsDir).catch(() => [] as string[]);
    expect(leftBehind.filter((name) => name.endsWith(".json"))).toEqual([]);
    await access(fixture.mediaDir);
  });

  it("13. sheets scope cancel closes the connect dialog before anything is linked", async () => {
    await startEnabled();

    await press("sh|0|n");
    await sendText(SHEET_URL);
    const scope = lastTextOrEdit();
    expect(String(scope?.params.text ?? "")).toBe(t("integrations-sheets-scope"));
    expect(buttonEntries(scope).some((button) => button.callbackData === "mm|cancel")).toBe(true);

    await press("mm|cancel");
    expect(await db().select().from(sheetLinks)).toHaveLength(0);
    expect(fakeSheets.calls).toEqual([]);
  });

  it("14. a stale button during the sheets dialog is answered and the dialog continues", async () => {
    await startEnabled();

    await press("sh|0|n");
    await press("sh|0|l");
    expect(callbackTexts()).toContain(t("common-dialog-active"));

    await sendText(SHEET_URL);
    expect(String(lastTextOrEdit()?.params.text ?? "")).toBe(t("integrations-sheets-scope"));
    await press("mm|cancel");
  });

  it("15. Notion token cancel closes the dialog before a token is saved", async () => {
    await startEnabled();

    await press("im|0|n");
    const prompt = lastTextOrEdit();
    expect(String(prompt?.params.text ?? "")).toBe(t("integrations-notion-instructions"));
    expect(buttonEntries(prompt).some((button) => button.callbackData === "mm|cancel")).toBe(true);

    await press("mm|cancel");
    const tokenMessage = await sendRememberedText(NOTION_TOKEN);
    expect(
      calls("deleteMessage").some(
        (call) => Number(call.params.message_id) === tokenMessage.message?.message_id,
      ),
    ).toBe(false);
    expect(fakeNotion.calls).toEqual([]);
  });

  it("16. AI brief cancel closes generation before the brief is sent", async () => {
    const fixture = await startEnabled();

    await press("ai|0|g");
    await press(`ai|${fixture.channel.number}|gc`);
    const prompt = lastTextOrEdit();
    expect(String(prompt?.params.text ?? "")).toBe(t("integrations-ai-brief-prompt"));
    expect(buttonEntries(prompt).some((button) => button.callbackData === "mm|cancel")).toBe(true);

    await press("mm|cancel");
    await sendText(BRIEF_SECRET);
    expect(fakeLlm.requests).toEqual([]);
    const jobs = await fixture.posting.integrations.getJobs([
      "waiting",
      "active",
      "delayed",
      "prioritized",
    ]);
    expect(jobs.filter((job) => job.name === "ai" && job.data.op === "generate")).toHaveLength(0);
  });

  it("17. logs never contain integration secrets, source texts or LLM output", async () => {
    await startEnabled();
    const forbidden = [
      ARCHIVE_SECRET_TEXT,
      BRIEF_SECRET,
      NOTION_TOKEN,
      INVALID_NOTION_TOKEN,
      LLM_OUTPUT_MARKER,
    ];
    for (const needle of forbidden) {
      expect(logLines.filter((line) => line.includes(needle))).toEqual([]);
    }
  });
});
