import { randomBytes } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { User } from "grammy/types";
import { DateTime } from "luxon";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  closeRedis,
  createBotRateLimiter,
  createRedisConnection,
} from "../src/infrastructure/queue/index.js";
import type { ChannelsApi, TenantDirectory } from "../src/modules/channels/index.js";
import type { ChannelRow } from "../src/modules/channels/schema.js";
import { createPostsModule } from "../src/modules/posts/index.js";
import { posts, slots, type PostRow } from "../src/modules/posts/schema.js";
import { createManualClock, MINUTE_MS, type ManualClock } from "../src/shared/index.js";
import { TEST_REDIS_URL } from "./setup/services.js";
import {
  botTexts,
  lastButtons,
  pressButton,
  sendPrivateMessage,
  setBotMember,
  type ChannelTestEnv,
} from "./support/channel-fixtures.js";
import type { FakeBot, FakeBotApi } from "./support/fake-bot-api.js";
import {
  createPostingFixture,
  eventsOf as postEventsOf,
  latestPost,
  noteById,
  photoUpdate,
  postById,
  runPublishJob,
  send,
  stickerUpdate,
  textUpdate,
  waitFor,
  type PostingApp,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import type { TestDatabase } from "./support/test-database.js";
import { tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_500_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_500_000_002, languageCode: "en", username: "owner" });
const AUTHOR = tgUser({ id: 9_500_000_003, languageCode: "en", username: "author" });
let lines: string[] = [];
const logger: Logger = createLogger({
  level: "debug",
  version: "test",
  destination: { write: (chunk: string) => void lines.push(chunk) },
});
let i18n: I18n;
let fake: FakeBotApi;
let testDb: TestDatabase;
let clock: ManualClock;
let posting: PostingApp;
let env: ChannelTestEnv;
let bot: FakeBot;
let channel: ChannelRow;
let marker: string;
let fixture: PostingFixture;

function en(key: string, params?: Record<string, string | number>): string {
  return i18n.t("en", key, params);
}

const db = () => testDb.handle.db;

/** Sends content as `user` and returns the new draft post. */
function draftFrom(user: User, update = textUpdate(user, `Hello ${marker}`)): Promise<PostRow> {
  return fixture.draftFrom(user, update);
}

/** Calls the bot made to the channel chat. */
function channelCalls(method?: string) {
  return fake
    .calls({ botId: bot.id })
    .filter(
      (call) =>
        Number(call.params.chat_id) === channel.telegramChatId &&
        (method === undefined || call.method === method),
    );
}

function sendCallsToChannel() {
  return channelCalls().filter((call) => call.method.startsWith("send"));
}

function alerts(): string[] {
  return fake
    .calls({ botId: bot.id, method: "answerCallbackQuery" })
    .flatMap((call) => (typeof call.params.text === "string" ? [call.params.text] : []));
}

/** `yyyyLLdd` of tomorrow in the channel time zone. */
function tomorrow(): string {
  return DateTime.fromMillis(clock.nowMs(), { zone: channel.timezone })
    .plus({ days: 1 })
    .toFormat("yyyyLLdd");
}

/** Schedules through the date and time buttons for tomorrow at `HHmm`. */
async function scheduleTomorrow(user: User, post: PostRow, time = "1100"): Promise<Date> {
  await pressButton(env, bot, user, `p|${post.number}|sch`);
  await pressButton(env, bot, user, `p|${post.number}|d.${tomorrow()}`);
  await pressButton(env, bot, user, `p|${post.number}|t.${tomorrow()}.${time}`);
  return DateTime.fromFormat(`${tomorrow()}${time}`, "yyyyLLddHHmm", {
    zone: channel.timezone,
  }).toJSDate();
}

const eventsOf = (postId: string) => postEventsOf(db(), postId);

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
});

beforeEach(async () => {
  lines = [];
  marker = `MARK${randomBytes(6).toString("hex")}`;
  clock = createManualClock(Date.now());
  fixture = await createPostingFixture({ logger, clock, owner: OWNER, adminId: ADMIN.id });
  ({ fake, testDb, posting, env, bot, channel } = fixture);
});

afterEach(async () => {
  await fixture.close();
  // Post content must never reach the logs.
  expect(lines.filter((line) => line.includes(marker))).toEqual([]);
});

afterAll(() => {
  lines = [];
});

describe("capture, schedule, publish", () => {
  it("1. text with entities: draft → channel → date buttons → publish", async () => {
    const text = `Bold ${marker}`;
    const post = await draftFrom(
      OWNER,
      textUpdate(OWNER, text, [{ type: "bold", offset: 0, length: 4 }]),
    );
    expect(post.status).toBe("draft");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      `${en("posts-draft-menu", { number: post.number, channel: "Main" })}`,
    );

    await pressButton(env, bot, OWNER, `p|${post.number}|ch`);
    await pressButton(env, bot, OWNER, `p|${post.number}|chs.${channel.number}`);
    const at = await scheduleTomorrow(OWNER, post);

    const job = await posting.publish.getJob(`publish-${post.id}`);
    expect(await job?.getState()).toBe("delayed");
    expect(job?.opts.delay).toBe(at.getTime() - clock.nowMs());
    expect((await postById(db(), post.id)).status).toBe("scheduled");

    clock.set(at);
    await runPublishJob(posting, post.id);
    const sent = channelCalls("sendMessage");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.params.text).toBe(text);
    expect(sent[0]?.params.entities).toEqual([{ type: "bold", offset: 0, length: 4 }]);

    const published = await postById(db(), post.id);
    expect(published.status).toBe("published");
    expect(published.messageIds).toHaveLength(1);
    const notice = fake
      .calls({ botId: bot.id, method: "sendMessage" })
      .filter((call) => Number(call.params.chat_id) === OWNER.id)
      .at(-1);
    expect(notice?.params.text).toBe(
      en("posts-published", { number: post.number, channel: "Main" }),
    );
    const button = (
      notice?.params.reply_markup as { inline_keyboard: { text: string; url?: string }[][] }
    ).inline_keyboard[0]?.[0];
    expect(button?.text).toBe(en("posts-btn-open"));
    expect(button?.url).toMatch(/^https:\/\/t\.me\/c\/\d+\/\d+$/);
  });

  it("2. photo with caption entities → sendPhoto", async () => {
    const post = await draftFrom(
      OWNER,
      photoUpdate(OWNER, {
        caption: `Caption ${marker}`,
        captionEntities: [{ type: "italic", offset: 0, length: 7 }],
      }),
    );
    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    await runPublishJob(posting, post.id);
    const [call] = channelCalls("sendPhoto");
    expect(call?.params.caption).toBe(`Caption ${marker}`);
    expect(call?.params.caption_entities).toEqual([{ type: "italic", offset: 0, length: 7 }]);
    expect((await postById(db(), post.id)).status).toBe("published");
  });

  it("3. album of three photos → one draft → one sendMediaGroup", async () => {
    const group = `g${Date.now()}`;
    const before = (await latestPost(db()))?.number ?? 0;
    await send(env, bot, photoUpdate(OWNER, { mediaGroupId: group, caption: `Album ${marker}` }));
    await send(env, bot, photoUpdate(OWNER, { mediaGroupId: group }));
    await send(env, bot, photoUpdate(OWNER, { mediaGroupId: group }));
    const post = await waitFor(async () => {
      const latest = await latestPost(db());
      return latest && latest.number > before ? latest : null;
    });
    expect(post.noteId).not.toBeNull();
    expect((await noteById(db(), post.noteId ?? "")).content.media).toHaveLength(3);

    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    await runPublishJob(posting, post.id);
    const groups = channelCalls("sendMediaGroup");
    expect(groups).toHaveLength(1);
    const media = groups[0]?.params.media as { caption?: string }[];
    expect(media).toHaveLength(3);
    expect(media[0]?.caption).toBe(`Album ${marker}`);
    expect(media[1]?.caption).toBeUndefined();
    expect((await postById(db(), post.id)).messageIds).toHaveLength(3);
    // Exactly one draft came out of the three parts.
    expect((await db().select().from(posts)).length).toBe(1);
  });

  it("4. a caption over 1024 characters blocks publishing", async () => {
    const caption = `${marker} ${"x".repeat(1500 - marker.length - 1)}`;
    const post = await draftFrom(OWNER, photoUpdate(OWNER, { caption }));
    expect(botTexts(env, bot, OWNER).at(-1)).toContain(
      en("posts-issue-caption_too_long", { limit: 1024, length: 1500 }),
    );
    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    expect(alerts().at(-1)).toBe(en("posts-error-content-invalid"));
    expect(await posting.publish.getJob(`publish-${post.id}`)).toBeUndefined();
  });

  it("refuses stickers and leaves commands to their handlers", async () => {
    await send(env, bot, stickerUpdate(OWNER));
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("posts-unsupported"));
    await sendPrivateMessage(env, bot, OWNER, "/schedule");
    expect(await latestPost(db())).toBeNull();
  });
});

describe("idempotency and recovery", () => {
  it("5. a job that finds `publishing` sets `unknown` and never sends", async () => {
    const post = await draftFrom(OWNER);
    const at = await scheduleTomorrow(OWNER, post);
    await db().update(posts).set({ status: "publishing" }).where(eq(posts.id, post.id));
    clock.set(at);
    await runPublishJob(posting, post.id);

    expect((await postById(db(), post.id)).status).toBe("unknown");
    expect(sendCallsToChannel()).toHaveLength(0);
    const notice = fake
      .calls({ botId: bot.id, method: "sendMessage" })
      .filter((call) => Number(call.params.chat_id) === OWNER.id)
      .at(-1);
    expect(notice?.params.text).toBe(en("posts-unknown", { number: post.number, channel: "Main" }));
    const buttons = (
      notice?.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }
    ).inline_keyboard.flat();
    expect(buttons.map((b) => b.callback_data)).toEqual([
      `p|${post.number}|ok`,
      `p|${post.number}|re`,
    ]);

    await pressButton(env, bot, OWNER, `p|${post.number}|ok`);
    expect((await postById(db(), post.id)).status).toBe("published");
    expect(await eventsOf(post.id)).toContain("marked_published");
  });

  it("6. running the publish job twice sends once", async () => {
    const post = await draftFrom(OWNER);
    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    await runPublishJob(posting, post.id);
    const again = await posting.publish.add(
      "publish",
      { postId: post.id },
      { jobId: `publish-${post.id}-again` },
    );
    const result = await again.waitUntilFinished(posting.publishEvents, 15_000);
    expect(result).toEqual({ status: "already_published" });
    expect(channelCalls("sendMessage")).toHaveLength(1);
  });

  it("7. rescheduling leaves one delayed job with the new delay", async () => {
    const post = await draftFrom(OWNER);
    await scheduleTomorrow(OWNER, post, "1100");
    const later = await scheduleTomorrow(OWNER, post, "1800");
    const jobs = (await posting.publish.getJobs(["delayed", "waiting"])).filter(
      (job) => job.data.postId === post.id,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.opts.delay).toBe(later.getTime() - clock.nowMs());
    expect(await eventsOf(post.id)).toEqual(["created", "scheduled", "rescheduled"]);
  });

  it("8. cancelling removes the job", async () => {
    const post = await draftFrom(OWNER);
    await scheduleTomorrow(OWNER, post);
    await pressButton(env, bot, OWNER, `p|${post.number}|cx`);
    await pressButton(env, bot, OWNER, `p|${post.number}|cxok`);
    expect(await posting.publish.getJob(`publish-${post.id}`)).toBeUndefined();
    expect((await postById(db(), post.id)).status).toBe("cancelled");
  });
});

describe("slots and permissions", () => {
  it("9. the next free slot skips a taken one", async () => {
    await pressButton(env, bot, OWNER, `sl|${channel.number}|add`);
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("posts-slots-ask"));
    await sendPrivateMessage(env, bot, OWNER, "пн-вс 09:00 18:00");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("posts-slots-added", { count: 14 }));
    expect(await db().select().from(slots)).toHaveLength(14);

    const expected: number[] = [];
    const start = DateTime.fromMillis(clock.nowMs(), { zone: channel.timezone }).startOf("day");
    for (let day = 0; expected.length < 2; day += 1) {
      for (const hour of [9, 18]) {
        const at = start.plus({ days: day }).set({ hour }).toMillis();
        if (at >= clock.nowMs() + MINUTE_MS && expected.length < 2) expected.push(at);
      }
    }

    const first = await draftFrom(OWNER);
    await pressButton(env, bot, OWNER, `p|${first.number}|slot`);
    const second = await draftFrom(OWNER, textUpdate(OWNER, `Second ${marker}`));
    await pressButton(env, bot, OWNER, `p|${second.number}|slot`);
    expect((await postById(db(), first.id)).publishAt?.getTime()).toBe(expected[0]);
    expect((await postById(db(), second.id)).publishAt?.getTime()).toBe(expected[1]);
  });

  it("10. an author may schedule own drafts only and may not publish now", async () => {
    await pressButton(env, bot, OWNER, `tm|${channel.number}|inv.w`);
    const invite = /start=join_([A-Za-z0-9_-]{22})/.exec(botTexts(env, bot, OWNER).at(-1) ?? "");
    await sendPrivateMessage(env, bot, AUTHOR, `/start join_${invite?.[1] ?? ""}`);

    const own = await draftFrom(AUTHOR, textUpdate(AUTHOR, `Author ${marker}`));
    expect(own.channelId).toBe(channel.id);
    await pressButton(env, bot, AUTHOR, `p|${own.number}|nowok`);
    expect(await posting.publish.getJob(`publish-${own.id}`)).toBeUndefined();
    expect((await postById(db(), own.id)).status).toBe("draft");

    await scheduleTomorrow(AUTHOR, own);
    expect((await postById(db(), own.id)).status).toBe("scheduled");

    const owners = await draftFrom(OWNER, textUpdate(OWNER, `Owner ${marker}`));
    await pressButton(env, bot, AUTHOR, `p|${owners.number}|t.${tomorrow()}.1100`);
    expect(alerts().at(-1)).toBe(en("posts-error-forbidden"));
    expect((await postById(db(), owners.id)).status).toBe("draft");
  });

  it("11. missing rights after the cache expires → failed and notified, nothing sent", async () => {
    const post = await draftFrom(OWNER);
    const at = await scheduleTomorrow(OWNER, post);
    setBotMember(env, bot, channel.telegramChatId, "administrator", ["can_edit_messages"]);
    clock.set(at);
    await runPublishJob(posting, post.id);

    const row = await postById(db(), post.id);
    expect(row.status).toBe("failed");
    expect(row.lastErrorCode).toBe("rights_missing");
    expect(sendCallsToChannel()).toHaveLength(0);
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      en("posts-failed", {
        number: post.number,
        channel: "Main",
        reason: en("posts-fail-rights_missing"),
      }),
    );
  });
});

describe("telegram errors", () => {
  async function publishNow(post: PostRow): Promise<unknown> {
    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    // grammY auto-retry backs off for about 45 s on repeated 500s.
    return runPublishJob(posting, post.id, 80_000);
  }

  it("12a. 403 fails without retry", async () => {
    const post = await draftFrom(OWNER);
    fake.injectError({
      method: "sendMessage",
      botId: bot.id,
      errorCode: 403,
      description: "Forbidden: bot was kicked",
    });
    expect(await publishNow(post)).toEqual({ status: "failed", code: "bot_forbidden" });
    expect((await postById(db(), post.id)).lastErrorCode).toBe("bot_forbidden");
  });

  it("12b. one 500 is retried by auto-retry", async () => {
    const post = await draftFrom(OWNER);
    fake.injectError({
      method: "sendMessage",
      botId: bot.id,
      errorCode: 500,
      description: "Internal Server Error",
    });
    expect(await publishNow(post)).toMatchObject({ status: "published" });
    expect(channelCalls("sendMessage")).toHaveLength(2);
  });

  it(
    "12c. four 500s fail attempt 1, BullMQ attempt 2 publishes",
    { timeout: 100_000 },
    async () => {
      const post = await draftFrom(OWNER);
      fake.injectError({
        method: "sendMessage",
        botId: bot.id,
        errorCode: 500,
        description: "Internal Server Error",
        times: 4,
      });
      expect(await publishNow(post)).toMatchObject({ status: "published" });
      expect(channelCalls("sendMessage")).toHaveLength(5);
      const job = await posting.publish.getJob(`publish-${post.id}`);
      expect(job?.attemptsMade).toBe(2);
    },
  );

  it("12d. a dropped connection → unknown, one call", async () => {
    const post = await draftFrom(OWNER);
    fake.injectConnectionDrop({ method: "sendMessage", botId: bot.id });
    expect(await publishNow(post)).toEqual({ status: "unknown", code: "network_error" });
    expect(channelCalls("sendMessage")).toHaveLength(1);
    expect((await postById(db(), post.id)).status).toBe("unknown");
  });

  it("13. the rate limiter defers the job, then it publishes", async () => {
    const redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    try {
      const limiter = createBotRateLimiter({ redis, botRatePerSecond: 30, logger });
      for (let i = 0; i < 5; i += 1) {
        await limiter.acquire(channel.botId, channel.telegramChatId, "channel");
      }
      const post = await draftFrom(OWNER);
      await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
      const job = await waitFor(async () => {
        const found = await posting.publish.getJob(`publish-${post.id}`);
        return found && (await found.getState()) === "delayed" ? found : null;
      });
      expect((await postById(db(), post.id)).status).toBe("scheduled");
      await job.waitUntilFinished(posting.publishEvents, 15_000);
      expect((await postById(db(), post.id)).status).toBe("published");
      expect(channelCalls("sendMessage")).toHaveLength(1);
    } finally {
      await closeRedis(redis);
    }
  });
});

describe("navigation", () => {
  it("schedule, slots and notes root screens reach the main menu", async () => {
    for (const command of ["/schedule", "/slots", "/notes"]) {
      await sendPrivateMessage(env, bot, OWNER, command);
      expect(lastButtons(env, bot, OWNER)).toContain("mm|home");
      await pressButton(env, bot, OWNER, "mm|home");
      expect(botTexts(env, bot, OWNER).at(-1)).toBe(
        en("tenants-menu-title", { username: bot.username }),
      );
    }
  });

  it("scheduled card → reschedule → back returns to the post card", async () => {
    const post = await draftFrom(OWNER);
    await scheduleTomorrow(OWNER, post);

    await sendPrivateMessage(env, bot, OWNER, `/post${post.number}`);
    expect(lastButtons(env, bot, OWNER)).toContain(`p|${post.number}|sch.c`);
    await pressButton(env, bot, OWNER, `p|${post.number}|sch.c`);
    expect(lastButtons(env, bot, OWNER)).toContain(`p|${post.number}|card`);

    await pressButton(env, bot, OWNER, `p|${post.number}|card`);
    expect(botTexts(env, bot, OWNER).at(-1)).toContain(
      `/post${post.number} · ${en("posts-status-scheduled")}`,
    );
    expect(lastButtons(env, bot, OWNER)).toContain(`p|${post.number}|sch.c`);
  });

  it("/newdraft cancel clears note mode and opens the main menu", async () => {
    await sendPrivateMessage(env, bot, OWNER, "/newdraft");
    expect(lastButtons(env, bot, OWNER)).toContain("p|0|ncx");

    await pressButton(env, bot, OWNER, "p|0|ncx");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      en("tenants-menu-title", { username: bot.username }),
    );

    await send(env, bot, textUpdate(OWNER, `Fresh ${marker}`));
    const fresh = await waitFor(() => latestPost(db()));
    expect(fresh.status).toBe("draft");
  });

  it("edit prompt cancel clears edit mode, so the next text is a new draft", async () => {
    const original = await draftFrom(OWNER);
    await pressButton(env, bot, OWNER, `p|${original.number}|edit`);
    expect(lastButtons(env, bot, OWNER)).toContain(`p|${original.number}|ecx`);

    await pressButton(env, bot, OWNER, `p|${original.number}|ecx`);
    await send(env, bot, textUpdate(OWNER, `Fresh ${marker}`));
    const fresh = await waitFor(async () => {
      const latest = await latestPost(db());
      return latest && latest.id !== original.id ? latest : null;
    });
    expect(fresh.status).toBe("draft");
    expect((await noteById(db(), fresh.noteId ?? "")).content.text).toBe(`Fresh ${marker}`);
    expect((await noteById(db(), original.noteId ?? "")).content.text).toBe(`Hello ${marker}`);
  });

  it("slot prompt cancel returns to the channel slots", async () => {
    await pressButton(env, bot, OWNER, `sl|${channel.number}|add`);
    expect(lastButtons(env, bot, OWNER)).toContain(`sl|${channel.number}|adx`);

    await pressButton(env, bot, OWNER, `sl|${channel.number}|adx`);
    expect(botTexts(env, bot, OWNER).at(-1) ?? "").toContain(
      en("posts-slots-title", { channel: "Main", timezone: channel.timezone }),
    );
    expect(lastButtons(env, bot, OWNER)).toContain("mm|home");
  });

  it("note rename cancel returns to the note card", async () => {
    await sendPrivateMessage(env, bot, OWNER, "/newdraft");
    await send(env, bot, textUpdate(OWNER, `Note ${marker}`));
    const text = botTexts(env, bot, OWNER).at(-1) ?? "";
    const noteNumber = Number(/\/note(\d+)/.exec(text)?.[1]);

    await sendPrivateMessage(env, bot, OWNER, `/note${noteNumber}`);
    await pressButton(env, bot, OWNER, `n|${noteNumber}|rn`);
    expect(lastButtons(env, bot, OWNER)).toContain(`n|${noteNumber}|rnx`);

    await pressButton(env, bot, OWNER, `n|${noteNumber}|rnx`);
    expect(botTexts(env, bot, OWNER).at(-1) ?? "").toContain(`/note${noteNumber} · `);
  });

  it("date prompt answers a stale button and cancel returns to the draft menu", async () => {
    const post = await draftFrom(OWNER);
    await pressButton(env, bot, OWNER, `p|${post.number}|sch`);
    await pressButton(env, bot, OWNER, `p|${post.number}|dt`);
    expect(lastButtons(env, bot, OWNER)).toContain(`p|${post.number}|dtx`);

    await pressButton(env, bot, OWNER, `p|${post.number}|menu`);
    expect(alerts().at(-1)).toBe(en("common-dialog-active"));

    await pressButton(env, bot, OWNER, `p|${post.number}|dtx`);
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(
      en("posts-draft-menu", { number: post.number, channel: "Main" }),
    );
  });
});

describe("editing and notes", () => {
  it("14. editing a published text post edits the channel message", async () => {
    const post = await draftFrom(OWNER);
    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    await runPublishJob(posting, post.id);
    const { messageIds } = await postById(db(), post.id);

    await pressButton(env, bot, OWNER, `p|${post.number}|edit`);
    await send(env, bot, textUpdate(OWNER, `Edited ${marker}`));
    const [edit] = channelCalls("editMessageText");
    expect(edit?.params.message_id).toBe(messageIds[0]);
    expect(edit?.params.text).toBe(`Edited ${marker}`);
    expect((await noteById(db(), post.noteId ?? "")).content.text).toBe(`Edited ${marker}`);
  });

  it("14b. changing media of a published post is refused", async () => {
    const post = await draftFrom(OWNER, photoUpdate(OWNER, { caption: `Photo ${marker}` }));
    await pressButton(env, bot, OWNER, `p|${post.number}|nowok`);
    await runPublishJob(posting, post.id);
    await pressButton(env, bot, OWNER, `p|${post.number}|edit`);
    await send(env, bot, photoUpdate(OWNER, { caption: `Other ${marker}` }));
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("posts-edit-media-unsupported"));
    expect(channelCalls("editMessageCaption")).toHaveLength(0);
  });

  it("14c. clearing capture input keeps the next text a new draft", async () => {
    const original = await draftFrom(OWNER);
    await pressButton(env, bot, OWNER, `p|${original.number}|edit`);

    const redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    try {
      const postsApi = createPostsModule({
        db: db(),
        redis,
        logger,
        i18n,
        queues: { publish: posting.publish, postLifecycle: posting.lifecycle },
        channels: {} as unknown as ChannelsApi,
        tenantDirectory: {} as unknown as TenantDirectory,
        getBotApi: () => Promise.resolve(null),
        rateLimiter: { acquire: () => Promise.resolve({ ok: true }) },
      }).api;
      expect(await postsApi.clearCaptureInput(channel.botId, OWNER.id)).toBe(true);
    } finally {
      await closeRedis(redis);
    }

    await send(env, bot, textUpdate(OWNER, `Fresh ${marker}`));
    const fresh = await waitFor(async () => {
      const latest = await latestPost(db());
      return latest && latest.id !== original.id ? latest : null;
    });
    expect(fresh.status).toBe("draft");
    expect((await noteById(db(), fresh.noteId ?? "")).content.text).toBe(`Fresh ${marker}`);
    expect((await noteById(db(), original.noteId ?? "")).content.text).toBe(`Hello ${marker}`);
  });

  it("15. /newdraft saves a note; /note<N> → use creates a new draft", async () => {
    await sendPrivateMessage(env, bot, OWNER, "/newdraft");
    expect(botTexts(env, bot, OWNER).at(-1)).toBe(en("posts-newdraft-prompt"));
    await send(env, bot, textUpdate(OWNER, `Note ${marker}`));
    expect(await latestPost(db())).toBeNull();
    const text = botTexts(env, bot, OWNER).at(-1) ?? "";
    const noteNumber = Number(/\/note(\d+)/.exec(text)?.[1]);
    expect(text).toBe(en("posts-note-saved", { number: noteNumber }));

    await sendPrivateMessage(env, bot, OWNER, `/note${noteNumber}`);
    await pressButton(env, bot, OWNER, `n|${noteNumber}|use`);
    const post = await waitFor(() => latestPost(db()));
    expect(post.status).toBe("draft");
    expect((await noteById(db(), post.noteId ?? "")).content.text).toBe(`Note ${marker}`);
  });

  it("a note used by a scheduled post cannot be deleted", async () => {
    const post = await draftFrom(OWNER);
    await scheduleTomorrow(OWNER, post);
    const note = await noteById(db(), post.noteId ?? "");
    await pressButton(env, bot, OWNER, `n|${note.number}|delok`);
    expect(alerts().at(-1)).toBe(en("notes-in-use"));
  });

  it("the content plan lists 12 posts on two pages in order", async () => {
    const planned: PostRow[] = [];
    for (let i = 0; i < 12; i += 1) {
      const post = await draftFrom(OWNER, textUpdate(OWNER, `Plan ${i} ${marker}`));
      const hour = String(8 + i).padStart(2, "0");
      await pressButton(env, bot, OWNER, `p|${post.number}|t.${tomorrow()}.${hour}00`);
      planned.push(post);
    }
    const scheduled = await db()
      .select()
      .from(posts)
      .where(and(eq(posts.status, "scheduled"), eq(posts.channelId, channel.id)));
    expect(scheduled).toHaveLength(12);

    await pressButton(env, bot, OWNER, `sc|${channel.number}|0`);
    const page1 = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(page1.startsWith(en("posts-plan-title", { channel: "Main" }))).toBe(true);
    const numbers = [...page1.matchAll(/\/post(\d+)/g)].map((m) => Number(m[1]));
    expect(numbers).toEqual(planned.slice(0, 10).map((p) => p.number));
    await pressButton(env, bot, OWNER, `sc|${channel.number}|1`);
    const page2 = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect([...page2.matchAll(/\/post(\d+)/g)].map((m) => Number(m[1]))).toEqual(
      planned.slice(10).map((p) => p.number),
    );
  });
});

describe("button time picker", () => {
  function setDec4_1437(): void {
    clock.set(
      DateTime.fromObject(
        { year: 2026, month: 12, day: 4, hour: 14, minute: 37 },
        { zone: channel.timezone },
      ).toMillis(),
    );
  }

  function lastInlineButtons() {
    const msgCalls = fake
      .calls({ botId: bot.id })
      .filter(
        (c) =>
          (c.method === "sendMessage" || c.method === "editMessageText") &&
          Number(c.params.chat_id) === OWNER.id,
      );
    const markup = msgCalls.at(-1)?.params.reply_markup as
      { inline_keyboard?: Array<Array<{ text: string; callback_data?: string }>> } | undefined;
    return markup?.inline_keyboard?.flat() ?? [];
  }

  function findButtonByText(buttons: ReturnType<typeof lastInlineButtons>, text: string) {
    return buttons.find((b) => b.text === text);
  }

  it("1. renders past hours as •, answers nop silently, snaps current hour 14 → 40, and schedules 15:05 with settings", async () => {
    setDec4_1437();
    const post = await draftFrom(OWNER);
    await db()
      .update(posts)
      .set({ options: { pin: true, unpinAfterMinutes: 120 } })
      .where(eq(posts.id, post.id));

    await pressButton(env, bot, OWNER, `p|${post.number}|sch`);
    const initialButtons = lastInlineButtons();
    const nopButtons = initialButtons.filter((b) => b.callback_data === `p|${post.number}|nop`);
    // Hours 00..13 are in the past at 14:37 → 14 past-hour buttons rendered as "•"
    const pastHourButtons = nopButtons.filter((b) => b.text === "•");
    expect(pastHourButtons).toHaveLength(14);

    // Pressing nop answers callbackQuery silently without editing the message
    const editsBeforeNop = fake.calls({ botId: bot.id, method: "editMessageText" }).length;
    const answersBeforeNop = fake.calls({ botId: bot.id, method: "answerCallbackQuery" }).length;
    await pressButton(env, bot, OWNER, `p|${post.number}|nop`);
    const answersAfterNop = fake.calls({ botId: bot.id, method: "answerCallbackQuery" });
    expect(answersAfterNop).toHaveLength(answersBeforeNop + 1);
    expect(answersAfterNop.at(-1)?.params.text).toBeUndefined();
    expect(fake.calls({ botId: bot.id, method: "editMessageText" })).toHaveLength(editsBeforeNop);

    // Choose current hour 14 → snaps to minute 40 and opens minutes view
    const hour14Btn = findButtonByText(initialButtons, "14");
    expect(hour14Btn?.callback_data).toBe(`p|${post.number}|k.20261204.14.40.m`);
    await pressButton(env, bot, OWNER, hour14Btn!.callback_data!);
    const min40Buttons = lastInlineButtons();
    expect(findButtonByText(min40Buttons, "✅ 40")).toBeDefined();

    // Go back to hours view, choose hour 15 → opens minutes view with relative time
    await pressButton(env, bot, OWNER, `p|${post.number}|k.20261204.14.40.h`);
    const hoursButtons = lastInlineButtons();
    const hour15Btn = findButtonByText(hoursButtons, "15");
    expect(hour15Btn?.callback_data).toBeDefined();
    await pressButton(env, bot, OWNER, hour15Btn!.callback_data!);
    const after15Text = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(after15Text).toContain("in 1 hour");

    // Choose minute 05 → ✅ 05 and Apply time button
    const minButtons = lastInlineButtons();
    const min05Btn = findButtonByText(minButtons, "05");
    expect(min05Btn?.callback_data).toBeDefined();
    await pressButton(env, bot, OWNER, min05Btn!.callback_data!);
    const after05Text = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(after05Text).toContain("in 28 minutes");
    const after05Buttons = lastInlineButtons();
    expect(findButtonByText(after05Buttons, "✅ 05")).toBeDefined();
    const applyBtn = findButtonByText(after05Buttons, en("posts-picker-apply"));
    expect(applyBtn?.callback_data).toBe(`p|${post.number}|ka.20261204.1505`);

    // Press Apply time → confirmation screen with channel, date/time, and settings
    await pressButton(env, bot, OWNER, applyBtn!.callback_data!);
    const confirmText = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(confirmText).toContain("Main");
    expect(confirmText).toContain("15:05");
    expect(confirmText).toContain(en("posts-picker-confirm-settings"));
    const confirmButtons = lastInlineButtons();
    const yesBtn = findButtonByText(confirmButtons, en("posts-picker-confirm-yes"));
    expect(yesBtn?.callback_data).toBe(`p|${post.number}|t.20261204.1505`);

    // Press Yes, schedule → delayed publish job created with exact delay
    await pressButton(env, bot, OWNER, yesBtn!.callback_data!);
    const at = DateTime.fromObject(
      { year: 2026, month: 12, day: 4, hour: 15, minute: 5 },
      { zone: channel.timezone },
    ).toJSDate();
    const jobs = await posting.publish.getJobs(["delayed"]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.opts.delay).toBe(at.getTime() - clock.nowMs());
    const scheduledText = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(scheduledText).toContain("Main");
    expect(scheduledText).toContain(`/post${post.number}`);
    expect(lastButtons(env, bot, OWNER).includes(`p|${post.number}|card`)).toBe(true);
  });

  it("2. preserves 15:05 across day strip selection and pages calendar to January 2027", async () => {
    setDec4_1437();
    const post = await draftFrom(OWNER);

    await pressButton(env, bot, OWNER, `p|${post.number}|sch`);
    const hour15Btn = findButtonByText(lastInlineButtons(), "15");
    await pressButton(env, bot, OWNER, hour15Btn!.callback_data!);
    const min05Btn = findButtonByText(lastInlineButtons(), "05");
    await pressButton(env, bot, OWNER, min05Btn!.callback_data!);

    // Press next day (20261205) on the day strip → keeps 15:05
    const nextDayBtn = lastInlineButtons().find((b) =>
      b.callback_data?.startsWith(`p|${post.number}|k.20261205.`),
    );
    expect(nextDayBtn).toBeDefined();
    await pressButton(env, bot, OWNER, nextDayBtn!.callback_data!);
    expect(lastButtons(env, bot, OWNER).includes(`p|${post.number}|ka.20261205.1505`)).toBe(true);

    // Open calendar → shows Hide calendar and → to 202701
    const showCalBtn = findButtonByText(lastInlineButtons(), en("posts-picker-show-calendar"));
    expect(showCalBtn?.callback_data).toBeDefined();
    await pressButton(env, bot, OWNER, showCalBtn!.callback_data!);
    const calButtons = lastInlineButtons();
    expect(findButtonByText(calButtons, en("posts-picker-hide-calendar"))).toBeDefined();
    const nextMonthBtn = calButtons.find(
      (b) => b.callback_data === `p|${post.number}|kc.202701.20261205.15.05`,
    );
    expect(nextMonthBtn).toBeDefined();

    // Page to January 2027 and pick day 10
    await pressButton(env, bot, OWNER, nextMonthBtn!.callback_data!);
    const janButtons = lastInlineButtons();
    const jan10Btn = janButtons.find(
      (b) => b.callback_data === `p|${post.number}|kc.202701.20270110.15.05`,
    );
    expect(jan10Btn).toBeDefined();
    await pressButton(env, bot, OWNER, jan10Btn!.callback_data!);
    const afterJan10Buttons = lastInlineButtons();
    expect(findButtonByText(afterJan10Buttons, "✅ 10")).toBeDefined();
    expect(
      afterJan10Buttons.some((b) => b.callback_data === `p|${post.number}|ka.20270110.1505`),
    ).toBe(true);
  });

  it("3. reschedules from the post card (sch.c), supports Back to card, and updates publish job", async () => {
    setDec4_1437();
    const post = await draftFrom(OWNER);
    await scheduleTomorrow(OWNER, post, "1100");
    const tom = tomorrow();

    // Open card and press sch.c
    await sendPrivateMessage(env, bot, OWNER, `/post${post.number}`);
    await pressButton(env, bot, OWNER, `p|${post.number}|sch.c`);
    const reschButtons = lastInlineButtons();
    expect(findButtonByText(reschButtons, "✅ 11")).toBeDefined();
    expect(reschButtons.some((b) => b.callback_data === `p|${post.number}|ka.${tom}.1100.c`)).toBe(
      true,
    );

    // Back returns to post card
    await pressButton(env, bot, OWNER, `p|${post.number}|card`);
    expect(lastButtons(env, bot, OWNER).includes(`p|${post.number}|sch.c`)).toBe(true);

    // Open sch.c again, pick 16:30, Apply time, Yes, schedule
    await pressButton(env, bot, OWNER, `p|${post.number}|sch.c`);
    const hour16Btn = findButtonByText(lastInlineButtons(), "16");
    await pressButton(env, bot, OWNER, hour16Btn!.callback_data!);
    const min30Btn = findButtonByText(lastInlineButtons(), "30");
    await pressButton(env, bot, OWNER, min30Btn!.callback_data!);
    await pressButton(env, bot, OWNER, `p|${post.number}|ka.${tom}.1630.c`);
    await pressButton(env, bot, OWNER, `p|${post.number}|t.${tom}.1630.c`);

    const newAt = DateTime.fromFormat(`${tom}1630`, "yyyyLLddHHmm", {
      zone: channel.timezone,
    }).toJSDate();
    const jobs = await posting.publish.getJobs(["delayed"]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.opts.delay).toBe(newAt.getTime() - clock.nowMs());
    expect(lastButtons(env, bot, OWNER).includes(`p|${post.number}|card`)).toBe(true);
  });

  it("4. shows day occupancy header for other posts on the same day and supports legacy d./t.", async () => {
    setDec4_1437();
    const tom = tomorrow();
    const p1 = await draftFrom(OWNER, textUpdate(OWNER, `First ${marker}`));
    await pressButton(env, bot, OWNER, `p|${p1.number}|t.${tom}.1000`);
    const p2 = await draftFrom(OWNER, textUpdate(OWNER, `Second ${marker}`));
    await pressButton(env, bot, OWNER, `p|${p2.number}|t.${tom}.1800`);

    const p3 = await draftFrom(OWNER, textUpdate(OWNER, `Third ${marker}`));
    await pressButton(env, bot, OWNER, `p|${p3.number}|d.${tom}`);
    const headerText = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(headerText).toContain("2 posts: 10:00, 18:00");
  });

  it("5. Enter manually (dt) → inline Cancel (dtx) returns to draft menu; /cancel exits to main menu", async () => {
    setDec4_1437();
    const post = await draftFrom(OWNER);

    await pressButton(env, bot, OWNER, `p|${post.number}|sch`);
    await pressButton(env, bot, OWNER, `p|${post.number}|dt`);
    expect(lastButtons(env, bot, OWNER).includes(`p|${post.number}|dtx`)).toBe(true);

    // Inline cancel returns to draft menu
    await pressButton(env, bot, OWNER, `p|${post.number}|dtx`);
    expect(lastButtons(env, bot, OWNER).includes(`p|${post.number}|sch`)).toBe(true);

    // Enter manually again, then /cancel exits to main menu
    await pressButton(env, bot, OWNER, `p|${post.number}|sch`);
    await pressButton(env, bot, OWNER, `p|${post.number}|dt`);
    await sendPrivateMessage(env, bot, OWNER, "/cancel");
    const cancelText = botTexts(env, bot, OWNER).at(-1) ?? "";
    expect(cancelText).toContain("Main menu");
  });
});
