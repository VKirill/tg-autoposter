import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";

import { count, eq } from "drizzle-orm";
import type { User } from "grammy/types";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startWebhookServer } from "../src/apps/webhook-server.js";
import { startWorker } from "../src/apps/worker.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import type { PostRow } from "../src/modules/posts/schema.js";
import {
  channelTemplates,
  hiddenReveals,
  hiddenTexts,
  postKeyboards,
  reactionCounters,
} from "../src/modules/templates/schema.js";
import type { AiShortener } from "../src/modules/templates/index.js";
import { createManualClock, ok, type ManualClock } from "../src/shared/index.js";
import { captureLogs, testConfig } from "./setup/services.js";
import {
  botTexts,
  connectTestChannel,
  deliver,
  lastButtons,
  pressButton,
  sendPrivateMessage,
} from "./support/channel-fixtures.js";
import { startFakeBotApi } from "./support/fake-bot-api.js";
import {
  createPostingFixture,
  finishJob,
  FULL_CHANNEL_RIGHTS,
  latestPost,
  noteById,
  photoUpdate,
  postById,
  textUpdate,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { createTestDatabase } from "./support/test-database.js";
import { callbackQuery, tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_700_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_700_000_002, languageCode: "en", username: "owner" });
const SECRET = "TEMPLATES-SECRET-TEXT";

type InlineRows = { text?: string; url?: string; callback_data?: string }[][];

let lines: string[] = [];
let logger: Logger;
let i18n: I18n;
let clock: ManualClock;
let fx: PostingFixture | null = null;
let marker: string;
let mediaTokens: string[] = [];
let botTokens: string[] = [];

type FixtureOptions = Partial<
  Omit<Parameters<typeof createPostingFixture>[0], "logger" | "clock" | "owner" | "adminId">
>;

const en = (key: string, params?: Record<string, string | number>) => i18n.t("en", key, params);

function fixture(): PostingFixture {
  if (!fx) throw new Error("posting fixture is not running");
  return fx;
}

async function setup(options: FixtureOptions = {}): Promise<void> {
  fx = await createPostingFixture({
    logger,
    clock,
    owner: OWNER,
    adminId: ADMIN.id,
    ...options,
  });
  botTokens.push(fx.bot.token);
}

/** Replaces the default fixture with one using another channel shape or dependency. */
async function restart(options: FixtureOptions): Promise<void> {
  const current = fixture();
  await current.close();
  if (fx === current) fx = null;
  await setup(options);
}

const db = () => fixture().db();

function channelCalls(method?: string) {
  const f = fixture();
  return f.fake
    .calls({ botId: f.bot.id })
    .filter(
      (call) =>
        Number(call.params.chat_id) === f.channel.telegramChatId &&
        (method === undefined || call.method === method),
    );
}

function markupRows(call: { params: Readonly<Record<string, unknown>> } | undefined): InlineRows {
  const markup = call?.params.reply_markup as { inline_keyboard?: InlineRows } | undefined;
  return markup?.inline_keyboard ?? [];
}

function alertCalls() {
  return fixture().fake.calls({ botId: fixture().bot.id, method: "answerCallbackQuery" });
}

function alertTexts(): string[] {
  return alertCalls().flatMap((call) =>
    typeof call.params.text === "string" ? [call.params.text] : [],
  );
}

/** Publishes through the menu and returns the fresh row with message ids. */
async function publish(post: PostRow): Promise<PostRow> {
  await fixture().publishNow(OWNER, post);
  return postById(db(), post.id);
}

/** A subscriber click on the first message of a published channel post. */
async function clickPost(user: User, data: string, post: PostRow): Promise<void> {
  const f = fixture();
  const messageId = post.messageIds[0];
  expect(messageId).toBeDefined();
  await deliver(
    f.env,
    f.bot,
    callbackQuery(user, data, {
      chatId: f.channel.telegramChatId,
      messageId: messageId ?? 0,
    }),
  );
}

async function albumDraft(parts = 2): Promise<PostRow> {
  const f = fixture();
  const before = (await latestPost(db()))?.number ?? 0;
  const group = `g${randomBytes(5).toString("hex")}`;
  await deliver(f.env, f.bot, photoUpdate(OWNER, { mediaGroupId: group, caption: SECRET }));
  for (let index = 1; index < parts; index += 1) {
    await deliver(f.env, f.bot, photoUpdate(OWNER, { mediaGroupId: group }));
  }
  return waitFor(async () => {
    const post = await latestPost(db());
    return post && post.number > before ? post : null;
  });
}

function expectCleanLogs(): void {
  const leaked = lines.filter(
    (line) =>
      line.includes(SECRET) ||
      line.includes(marker) ||
      mediaTokens.some((token) => token !== "" && line.includes(token)) ||
      botTokens.some((token) => token !== "" && line.includes(token)),
  );
  if (leaked.length > 0) console.error(lines.join("\n"));
  expect(leaked).toEqual([]);
}

beforeAll(async () => {
  i18n = await createI18n({
    localesDir: LOCALES_DIR,
    defaultLocale: "en",
    logger: createLogger({ level: "silent", version: "test" }),
  });
});

beforeEach(async () => {
  lines.length = 0;
  logger = captureLogs(lines);
  mediaTokens = [];
  botTokens = [];
  marker = `MARK${randomBytes(6).toString("hex")}`;
  clock = createManualClock(Date.now());
  await setup();
});

afterEach(async () => {
  if (fx) {
    await fx.close();
    fx = null;
  }
  // Post text, signed media tokens and bot tokens must never reach the logs.
  expectCleanLogs();
});

afterAll(() => {
  lines = [];
});

describe("template rendering", () => {
  it("applies the signature, two button rows and reactions to a published text post", async () => {
    const f = fixture();
    const signature = { text: "Signed by bot", entities: [{ type: "bold", offset: 0, length: 6 }] };
    await f.templates.setTemplate(f.channel.id, "regular", {
      signature,
      buttons: [
        [
          { text: "First", url: "https://example.test/1" },
          { text: "Second", url: "https://example.test/2" },
        ],
        [{ text: "Third", url: "tg://resolve?domain=example" }],
      ],
      reactions: ["👍", "👎"],
    });

    const text = `${SECRET} body ${marker}`;
    const draft = await f.draftFrom(
      OWNER,
      textUpdate(OWNER, text, [{ type: "italic", offset: 0, length: 4 }]),
    );
    const post = await publish(draft);
    const sent = channelCalls("sendMessage").at(-1);
    expect(sent?.params.text).toBe(`${text}\n\n${signature.text}`);
    const shift = text.length + 2;
    expect(sent?.params.entities).toEqual(
      expect.arrayContaining([
        { type: "italic", offset: 0, length: 4 },
        { type: "bold", offset: shift, length: 6 },
      ]),
    );

    const rows = markupRows(sent);
    expect(rows.map((row) => row.map((button) => button.text))).toEqual([
      ["First", "Second"],
      ["Third"],
      ["👍", "👎"],
    ]);
    expect(rows[0]?.map((button) => button.url)).toEqual([
      "https://example.test/1",
      "https://example.test/2",
    ]);
    expect(rows[2]?.map((button) => button.callback_data)).toEqual([
      `rx|${post.number}|0`,
      `rx|${post.number}|1`,
    ]);

    const [keyboard] = await db()
      .select()
      .from(postKeyboards)
      .where(eq(postKeyboards.postId, post.id));
    expect(keyboard?.rows).toHaveLength(3);
    const [counters] = await db()
      .select()
      .from(reactionCounters)
      .where(eq(reactionCounters.postId, post.id));
    expect(counters?.emojis).toEqual(["👍", "👎"]);
    expect(counters?.counts).toEqual([0, 0]);
  });

  it("adds the comments URL for a public channel with a discussion group", async () => {
    await restart({
      username: "main_channel",
      discussionChatId: -1_009_700_000_001,
    });
    const f = fixture();
    await f.templates.setTemplate(f.channel.id, "regular", { commentsButton: true });
    const post = await publish(await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} ${marker}`)));

    const edits = channelCalls("editMessageReplyMarkup");
    expect(edits).toHaveLength(1);
    const rows = markupRows(edits[0]);
    expect(rows.at(-1)?.[0]?.text).toBe(en("templates-comments-button"));
    expect(rows.at(-1)?.[0]?.url).toBe(`https://t.me/main_channel/${post.messageIds[0]}?comment=1`);
  });

  it("uses the private /c/ comments URL when the channel has no username", async () => {
    await restart({ discussionChatId: -1_009_700_000_002 });
    const f = fixture();
    await f.templates.setTemplate(f.channel.id, "regular", { commentsButton: true });
    const post = await publish(await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} ${marker}`)));

    const internal = String(f.channel.telegramChatId).replace(/^-100/, "");
    const rows = markupRows(channelCalls("editMessageReplyMarkup")[0]);
    expect(rows.at(-1)?.[0]?.url).toBe(
      `https://t.me/c/${internal}/${post.messageIds[0]}?comment=1`,
    );
  });

  it("does not edit a keyboard onto an album, even when comments are enabled", async () => {
    await restart({ discussionChatId: -1_009_700_000_003 });
    const f = fixture();
    await f.templates.setTemplate(f.channel.id, "regular", { commentsButton: true });
    const post = await publish(await albumDraft(3));
    expect(post.messageIds).toHaveLength(3);
    expect(channelCalls("editMessageReplyMarkup")).toHaveLength(0);
  });

  it("blocks scheduling when the signature pushes a caption over 1024 characters", async () => {
    const f = fixture();
    const signatureText = "sign";
    await f.templates.setTemplate(f.channel.id, "regular", {
      signature: { text: signatureText, entities: [] },
    });
    const caption = `${SECRET} ${"x".repeat(1020 - SECRET.length - 1)}`;
    const post = await f.draftFrom(OWNER, photoUpdate(OWNER, { caption }));
    const length = caption.length + signatureText.length + 2;
    const issue = en("posts-issue-caption_too_long", { limit: 1024, length });
    expect(botTexts(f.env, f.bot, OWNER).some((text) => text.includes(issue))).toBe(true);

    await pressButton(f.env, f.bot, OWNER, `p|${post.number}|nowok`);
    expect(alertTexts().at(-1)).toBe(issue);
    expect(await f.posting.publish.getJob(`publish-${post.id}`)).toBeUndefined();
    expect((await postById(db(), post.id)).status).toBe("draft");
  });

  it("applies channel defaults but keeps an explicit silent choice", async () => {
    const f = fixture();
    await f.templates.setTemplate(f.channel.id, "regular", {
      defaults: { pin: true, deleteAfterMinutes: 1440 },
    });
    await connectTestChannel(f.env, f.bot, {
      chatId: f.channel.telegramChatId - 10_000,
      kind: "channel",
      title: "Second",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });

    const draft = await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} ${marker}`));
    expect(draft.channelId).toBeNull();
    await pressButton(f.env, f.bot, OWNER, `po|${draft.number}|menu`);
    await pressButton(f.env, f.bot, OWNER, `po|${draft.number}|sil`);
    expect((await postById(db(), draft.id)).options.silent).toBe(true);

    await pressButton(f.env, f.bot, OWNER, `p|${draft.number}|ch`);
    await pressButton(f.env, f.bot, OWNER, `p|${draft.number}|chs.${f.channel.number}`);
    const chosen = await postById(db(), draft.id);
    expect(chosen.channelId).toBe(f.channel.id);
    expect(chosen.options).toMatchObject({
      pin: true,
      deleteAfterMinutes: 1440,
      silent: true,
    });
  });
});

describe("template dialogs", () => {
  async function regularTemplateRow() {
    const f = fixture();
    const rows = await db()
      .select()
      .from(channelTemplates)
      .where(eq(channelTemplates.channelId, f.channel.id));
    return rows.find((row) => row.profile === "regular");
  }

  it("cancels the signature dialog with a Back keyboard and does not save the next text", async () => {
    const f = fixture();
    const action = `tp|${f.channel.number}|r.sg`;
    const cancelData = `tp|${f.channel.number}|r.sgx`;
    const backData = `tp|${f.channel.number}|r.v`;

    await pressButton(f.env, f.bot, OWNER, action);
    expect(botTexts(f.env, f.bot, OWNER).at(-1)).toBe(en("templates-signature-prompt"));
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(cancelData);

    await pressButton(f.env, f.bot, OWNER, cancelData);
    expect(botTexts(f.env, f.bot, OWNER).at(-1)).toBe(en("common-cancelled"));
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(backData);

    await pressButton(f.env, f.bot, OWNER, backData);
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(action);

    await sendPrivateMessage(f.env, f.bot, OWNER, `Not a signature ${marker}`);
    expect((await regularTemplateRow())?.signature ?? null).toBeNull();
  });

  it("returns from the watermark menu to the template menu", async () => {
    const f = fixture();
    const templateMenu = `tp|${f.channel.number}|r.v`;
    await pressButton(f.env, f.bot, OWNER, `tp|${f.channel.number}|r.wm`);
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(templateMenu);

    await pressButton(f.env, f.bot, OWNER, templateMenu);
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(`tp|${f.channel.number}|r.sg`);
  });

  it("answers a stale template-menu button and still accepts the signature", async () => {
    const f = fixture();
    const signature = `Signed ${marker}`;
    await pressButton(f.env, f.bot, OWNER, `tp|${f.channel.number}|r.sg`);
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(`tp|${f.channel.number}|r.sgx`);

    await pressButton(f.env, f.bot, OWNER, `tp|${f.channel.number}|r.v`);
    expect(alertTexts().at(-1)).toBe(en("common-dialog-active"));
    expect(botTexts(f.env, f.bot, OWNER).at(-1)).toBe(en("templates-signature-prompt"));

    await sendPrivateMessage(f.env, f.bot, OWNER, signature);
    expect(botTexts(f.env, f.bot, OWNER).at(-1)).toBe(en("templates-saved"));
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(`tp|${f.channel.number}|r.v`);
    expect((await regularTemplateRow())?.signature).toMatchObject({ text: signature });
  });
});

describe("public interactions", () => {
  it("counts concurrent reaction votes exactly and throttles the keyboard refresh", async () => {
    const f = fixture();
    await f.templates.setTemplate(f.channel.id, "regular", { reactions: ["👍", "👎"] });
    const post = await publish(await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} ${marker}`)));
    const queue = f.posting.lifecycle;
    await queue.pause();
    f.fake.clearCalls();

    let finished: Promise<unknown> | undefined;
    try {
      const voters = Array.from({ length: 20 }, (_, index) =>
        tgUser({ id: 9_700_100_000 + index, languageCode: "en" }),
      );
      await Promise.all(voters.map((user) => clickPost(user, `rx|${post.number}|0`, post)));

      const toggle = tgUser({ id: 9_700_199_001, languageCode: "en" });
      await clickPost(toggle, `rx|${post.number}|0`, post);
      await clickPost(toggle, `rx|${post.number}|0`, post);
      const switching = tgUser({ id: 9_700_199_002, languageCode: "en" });
      await clickPost(switching, `rx|${post.number}|0`, post);
      await clickPost(switching, `rx|${post.number}|1`, post);

      const [counters] = await db()
        .select()
        .from(reactionCounters)
        .where(eq(reactionCounters.postId, post.id));
      expect(counters?.counts).toEqual([20, 1]);

      const jobs = (await queue.getJobs(["delayed", "waiting", "active", "prioritized"])).filter(
        (job) => job.name === "reactions-refresh" && job.data.postId === post.id,
      );
      expect(jobs).toHaveLength(1);
      const job = jobs[0];
      if (!job) throw new Error("reactions-refresh job missing");
      if ((await job.getState()) === "delayed") await job.promote();
      finished = job.waitUntilFinished(f.posting.lifecycleEvents, 10_000);
    } finally {
      await queue.resume();
    }

    expect(await finished).toEqual({ refreshed: true });
    const edits = channelCalls("editMessageReplyMarkup");
    expect(edits).toHaveLength(1);
    const rows = markupRows(edits[0]);
    expect(rows.at(-1)?.map((button) => button.text)).toEqual(["👍 20", "👎 1"]);

    const privateDenials = f.fake
      .calls({ botId: f.bot.id, method: "sendMessage" })
      .filter((call) => call.params.text === en("tenants-bot-private"));
    expect(privateDenials).toEqual([]);
  });

  it("reveals short hidden text in an alert and long hidden text through a deep link", async () => {
    const f = fixture();
    const subscriber = tgUser({ id: 9_700_200_001, languageCode: "en" });
    const hidden150 = `${SECRET}${"x".repeat(150 - SECRET.length)}`;
    const shortDraft = await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} short ${marker}`));
    await f.templates.setHidden(shortDraft.id, "Open", { text: hidden150, entities: [] });
    const shortPost = await publish(shortDraft);

    await clickPost(subscriber, `hd|${shortPost.number}|r`, shortPost);
    let answer = alertCalls().at(-1);
    expect(answer?.params.show_alert).toBe(true);
    expect(answer?.params.text).toBe(hidden150);

    const hidden600 = `${SECRET}${"y".repeat(600 - SECRET.length)}`;
    const longDraft = await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} long ${marker}`));
    await f.templates.setHidden(longDraft.id, "Open", { text: hidden600, entities: [] });
    const longPost = await publish(longDraft);
    await clickPost(subscriber, `hd|${longPost.number}|r`, longPost);
    answer = alertCalls().at(-1);
    expect(answer?.params.url).toBe(`https://t.me/${f.bot.username}?start=h_${longPost.number}`);

    await sendPrivateMessage(f.env, f.bot, subscriber, `/start h_${longPost.number}`);
    const privateMessages = f.fake
      .calls({ botId: f.bot.id, method: "sendMessage" })
      .filter((call) => Number(call.params.chat_id) === subscriber.id);
    expect(privateMessages).toHaveLength(1);
    expect(privateMessages[0]?.params.text).toBe(hidden600);
    expect(privateMessages[0]?.params.text).not.toBe(en("tenants-bot-private"));

    const [hidden] = await db()
      .select()
      .from(hiddenTexts)
      .where(eq(hiddenTexts.postId, longPost.id));
    expect(hidden?.revealCount).toBe(2);
    const [users] = await db()
      .select({ users: count() })
      .from(hiddenReveals)
      .where(eq(hiddenReveals.postId, longPost.id));
    expect(users?.users).toBe(1);
  });

  it("answers a quiz once per user and shows the counts on the post card", async () => {
    const f = fixture();
    const first = tgUser({ id: 9_700_300_001, languageCode: "en" });
    const second = tgUser({ id: 9_700_300_002, languageCode: "en" });
    const draft = await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} quiz ${marker}`));
    await f.templates.setQuiz(draft.id, {
      options: ["Yes", "No"],
      correctIndex: 0,
      explanation: "Because yes.",
    });
    const post = await publish(draft);

    await clickPost(first, `qz|${post.number}|0`, post);
    expect(String(alertCalls().at(-1)?.params.text)).toMatch(/^✅/);
    await clickPost(first, `qz|${post.number}|1`, post);
    expect(String(alertCalls().at(-1)?.params.text)).toContain("already answered");
    await clickPost(second, `qz|${post.number}|1`, post);
    expect(String(alertCalls().at(-1)?.params.text)).toMatch(/^❌/);

    await sendPrivateMessage(f.env, f.bot, OWNER, `/post${post.number}`);
    const card = botTexts(f.env, f.bot, OWNER).at(-1) ?? "";
    expect(card).toContain(en("templates-card-quiz", { total: 2, correctPercent: 50 }));
    expect(card).toContain(en("templates-card-quiz-option", { index: 1, option: "Yes", count: 1 }));
    expect(card).toContain(en("templates-card-quiz-option", { index: 2, option: "No", count: 1 }));
  });
});

describe("long formats", () => {
  const longCaption = () => `${SECRET} ${"x".repeat(2000 - SECRET.length - 1)}`;

  it("builds a signed link preview image, publishes it and serves it over HTTP", async () => {
    const f = fixture();
    const draft = await f.draftFrom(OWNER, photoUpdate(OWNER, { caption: longCaption() }));
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(`lf|${draft.number}|lp`);

    const note = await noteById(db(), draft.noteId ?? "");
    const media = note.content.media[0];
    expect(media?.type).toBe("photo");
    f.fake.addFile(media?.fileId ?? "", {
      filePath: `${media?.fileId}.jpg`,
      content: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    });

    await pressButton(f.env, f.bot, OWNER, `lf|${draft.number}|lp`);
    expect(
      await finishJob(f.posting.media, f.posting.mediaEvents, `preview-image-${draft.id}`),
    ).toEqual({ stored: true, bytes: 4 });
    await stat(`${f.mediaDir}/previews/${draft.id}.jpg`);

    const post = await publish(draft);
    const sent = channelCalls("sendMessage").at(-1);
    const preview = sent?.params.link_preview_options as
      { url?: string; prefer_large_media?: boolean; show_above_text?: boolean } | undefined;
    expect(preview).toMatchObject({ prefer_large_media: true, show_above_text: true });
    expect(preview?.url).toMatch(/^https:\/\/tg\.example\.test\/m\//);
    const token = new URL(preview?.url ?? "").pathname.replace(/^\/m\//, "");
    mediaTokens.push(token);

    const response = await f.posting.app.server.inject({ method: "GET", url: `/m/${token}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/jpeg");
    expect(response.body.length).toBeGreaterThan(0);
    expect(post.status).toBe("published");
  });

  it("shows the public-URL reason in the disabled link-preview slot", async () => {
    const standard = fixture();
    fx = null;
    await standard.close();

    const pollFake = await startFakeBotApi();
    const pollDb = await createTestDatabase(logger);
    const primary = pollFake.addBot({ username: "polling_primary" });
    botTokens.push(primary.token);
    const config = testConfig({
      DATABASE_URL: pollDb.url,
      TELEGRAM_API_ROOT: pollFake.url,
      DEFAULT_LOCALE: "en",
      UPDATES_MODE: "polling",
      HOSTED_MODE: "false",
      BOT_TOKEN: primary.token,
      ADMIN_TELEGRAM_IDS: String(OWNER.id),
      RICH_MESSAGES_ENABLED: "true",
    });
    const app = await startWebhookServer(config, logger, { clock });
    const worker = await startWorker(config, logger, { clock });
    try {
      pollFake.enqueueUpdate(primary.id, photoUpdate(OWNER, { caption: longCaption() }));
      const post = await waitFor(() => latestPost(pollDb.handle.db));
      const env = { fake: pollFake, app, primary };
      await waitFor(async () =>
        lastButtons(env, primary, OWNER).includes(`lf|${post.number}|x.link_preview`) ? true : null,
      );

      const click = callbackQuery(OWNER, `lf|${post.number}|x.link_preview`, {
        chatId: OWNER.id,
        messageId: 1,
      });
      // `photoUpdate` uses high ids; polling would treat the builder's low id as already seen.
      pollFake.enqueueUpdate(primary.id, { ...click, update_id: 2_000_000 + post.number });
      const expected = en("templates-long-preview-needs-url");
      const answer = await waitFor(async () =>
        pollFake
          .calls({ botId: primary.id, method: "answerCallbackQuery" })
          .find((call) => call.params.text === expected),
      );
      expect(answer?.params.show_alert).toBe(true);
    } finally {
      await worker.lifecycle.shutdown("SIGTERM");
      await app.lifecycle.shutdown("SIGTERM");
      await pollFake.close();
      await pollDb.drop();
    }
  });

  it("publishes a long caption as a rich message after the rich choice", async () => {
    const f = fixture();
    const draft = await f.draftFrom(OWNER, photoUpdate(OWNER, { caption: longCaption() }));
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(`lf|${draft.number}|rc`);

    await pressButton(f.env, f.bot, OWNER, `lf|${draft.number}|rc`);
    await publish(draft);
    const rich = channelCalls("sendRichMessage");
    expect(rich).toHaveLength(1);
    expect(rich[0]?.params.rich_message).toMatchObject({ blocks: expect.any(Array) });
    expect(channelCalls("sendPhoto")).toHaveLength(0);
  });

  it("hides the AI slot with the disabled shortener", async () => {
    const f = fixture();
    const draft = await f.draftFrom(OWNER, photoUpdate(OWNER, { caption: longCaption() }));
    const buttons = lastButtons(f.env, f.bot, OWNER);
    expect(buttons).toContain(`lf|${draft.number}|lp`);
    expect(buttons).toContain(`lf|${draft.number}|rc`);
    expect(buttons).not.toContain(`lf|${draft.number}|ai`);
  });

  it("replaces the caption and refreshes the preview when the AI shortener succeeds", async () => {
    const shortened = `${SECRET} ${"s".repeat(900 - SECRET.length - 1)}`;
    const fakeShortener: AiShortener = {
      enabled: true,
      shorten: () => Promise.resolve(ok({ text: shortened, entities: [] })),
    };
    await restart({ overrides: { aiShortener: fakeShortener } });
    const f = fixture();
    const draft = await f.draftFrom(OWNER, photoUpdate(OWNER, { caption: longCaption() }));
    expect(lastButtons(f.env, f.bot, OWNER)).toContain(`lf|${draft.number}|ai`);

    await pressButton(f.env, f.bot, OWNER, `lf|${draft.number}|ai`);
    expect(
      await finishJob(
        f.posting.integrations,
        f.posting.integrationsEvents,
        `ai-shorten-${draft.id}`,
      ),
    ).toEqual({ shortened: true });

    const note = await noteById(db(), draft.noteId ?? "");
    expect(note.content.text).toBe(shortened);
    const ownerPhotos = f.fake
      .calls({ botId: f.bot.id, method: "sendPhoto" })
      .filter((call) => Number(call.params.chat_id) === OWNER.id);
    expect(ownerPhotos.at(-1)?.params.caption).toBe(shortened);
  });
});

describe("channel default pin and delete screens", () => {
  const lastOwnerMenuRows = (): InlineRows => {
    const f = fixture();
    const call = f.fake
      .calls({ botId: f.bot.id })
      .filter(
        (c) =>
          (c.method === "sendMessage" || c.method === "editMessageText") &&
          Number(c.params.chat_id) === OWNER.id &&
          c.params.reply_markup !== undefined,
      )
      .at(-1);
    return markupRows(call);
  };

  it("lets the owner pick pin for 8 h and delete after 24 h and shows them on a new draft", async () => {
    const f = fixture();
    const ch = f.channel.number;

    await pressButton(f.env, f.bot, OWNER, `tp|${ch}|r.df`);
    const defaultButtons = lastButtons(f.env, f.bot, OWNER);
    expect(defaultButtons).toContain(`td|${ch}|r.pm`);
    expect(defaultButtons).toContain(`td|${ch}|r.dm`);

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.pm`);
    const pinButtons = lastButtons(f.env, f.bot, OWNER);
    expect(pinButtons).toContain(`td|${ch}|r.pn.480`);
    expect(pinButtons).toContain(`td|${ch}|r.pf`);
    expect(pinButtons).toContain(`td|${ch}|r.p0`);
    expect(pinButtons).toContain(`tp|${ch}|r.df`);

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.pn.480`);
    const afterPinButtons = lastOwnerMenuRows().flat();
    expect(afterPinButtons.find((b) => b.callback_data === `td|${ch}|r.pm`)?.text).toBe(
      `📌 ${en("posts-pin-for-value", { duration: "8 h" })}`,
    );

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.dm`);
    expect(botTexts(f.env, f.bot, OWNER).at(-1)).toContain("48");
    const deleteButtons = lastButtons(f.env, f.bot, OWNER);
    expect(deleteButtons).toContain(`td|${ch}|r.dl.1440`);
    expect(deleteButtons).toContain(`td|${ch}|r.dl.0`);
    expect(deleteButtons).toContain(`tp|${ch}|r.df`);

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.dl.1440`);
    const afterDeleteButtons = lastOwnerMenuRows().flat();
    expect(afterDeleteButtons.find((b) => b.callback_data === `td|${ch}|r.dm`)?.text).toBe(
      `⏳ ${en("posts-delete-after-value", { duration: "24 h" })}`,
    );

    const draft = await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} ${marker}`));
    expect(draft.channelId).toBe(f.channel.id);
    expect(draft.options).toMatchObject({
      pin: true,
      unpinAfterMinutes: 480,
      deleteAfterMinutes: 1440,
    });

    const draftButtons = lastOwnerMenuRows().flat();
    expect(draftButtons.find((b) => b.callback_data === `po|${draft.number}|pm.m`)?.text).toBe(
      `📌 ${en("posts-pin-for-value", { duration: "8 h" })}`,
    );
    expect(draftButtons.find((b) => b.callback_data === `po|${draft.number}|dm.m`)?.text).toBe(
      `⏳ ${en("posts-delete-after-value", { duration: "24 h" })}`,
    );
  });

  it("keeps explicit draft pin and delete choices over channel defaults", async () => {
    const f = fixture();
    await f.templates.setTemplate(f.channel.id, "regular", {
      defaults: { pin: true, unpinAfterMinutes: 480, deleteAfterMinutes: 1440 },
    });
    await connectTestChannel(f.env, f.bot, {
      chatId: f.channel.telegramChatId - 10_000,
      kind: "channel",
      title: "Second",
      rights: FULL_CHANNEL_RIGHTS,
      from: OWNER,
    });

    const draft = await f.draftFrom(OWNER, textUpdate(OWNER, `${SECRET} ${marker}`));
    expect(draft.channelId).toBeNull();

    await pressButton(f.env, f.bot, OWNER, `po|${draft.number}|pm.m`);
    await pressButton(f.env, f.bot, OWNER, `po|${draft.number}|pn.120.m`);
    await pressButton(f.env, f.bot, OWNER, `po|${draft.number}|dm.m`);
    await pressButton(f.env, f.bot, OWNER, `po|${draft.number}|dl.720.m`);

    await pressButton(f.env, f.bot, OWNER, `p|${draft.number}|ch`);
    await pressButton(f.env, f.bot, OWNER, `p|${draft.number}|chs.${f.channel.number}`);

    const chosen = await postById(db(), draft.id);
    expect(chosen.channelId).toBe(f.channel.id);
    expect(chosen.options).toMatchObject({
      pin: true,
      unpinAfterMinutes: 120,
      deleteAfterMinutes: 720,
    });

    const draftButtons = lastOwnerMenuRows().flat();
    expect(draftButtons.find((b) => b.callback_data === `po|${draft.number}|pm.m`)?.text).toBe(
      `📌 ${en("posts-pin-for-value", { duration: "2 h" })}`,
    );
    expect(draftButtons.find((b) => b.callback_data === `po|${draft.number}|dm.m`)?.text).toBe(
      `⏳ ${en("posts-delete-after-value", { duration: "12 h" })}`,
    );
  });

  it("rejects invalid presets and preserves legacy default callbacks", async () => {
    const f = fixture();
    const ch = f.channel.number;

    await pressButton(f.env, f.bot, OWNER, `tp|${ch}|r.df`);
    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.pn.999`);
    expect(alertTexts().at(-1)).toBe(en("common-error-expired"));

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.bogus`);
    expect(alertTexts().at(-1)).toBe(en("common-error-expired"));

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.un.720`);
    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.dl.2870`);
    const afterLegacy = lastOwnerMenuRows().flat();
    expect(afterLegacy.find((b) => b.callback_data === `td|${ch}|r.pm`)?.text).toBe(
      `📌 ${en("posts-pin-for-value", { duration: "12 h" })}`,
    );
    expect(afterLegacy.find((b) => b.callback_data === `td|${ch}|r.dm`)?.text).toBe(
      `⏳ ${en("posts-delete-after-value", { duration: "48 h" })}`,
    );

    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.p0`);
    await pressButton(f.env, f.bot, OWNER, `td|${ch}|r.dl.0`);
    const afterClear = lastOwnerMenuRows().flat();
    expect(afterClear.find((b) => b.callback_data === `td|${ch}|r.pm`)?.text).toBe(
      `📌 ${en("posts-pin-none")}`,
    );
    expect(afterClear.find((b) => b.callback_data === `td|${ch}|r.dm`)?.text).toBe(
      `⏳ ${en("posts-delete-none")}`,
    );
  });
});
