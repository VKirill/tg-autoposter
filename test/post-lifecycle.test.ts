import { randomBytes } from "node:crypto";

import type { Job } from "bullmq";
import { and, eq } from "drizzle-orm";
import type { User } from "grammy/types";
import { DateTime } from "luxon";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import { scheduleJob } from "../src/infrastructure/queue/index.js";
import { channelTopics } from "../src/modules/channels/schema.js";
import type { PostOptions } from "../src/modules/posts/models/post-options.js";
import { posts, type PostRow } from "../src/modules/posts/schema.js";
import { createManualClock, HOUR_MS, MINUTE_MS, type ManualClock } from "../src/shared/index.js";
import { botTexts, lastButtons, pressButton, setBotMember } from "./support/channel-fixtures.js";
import {
  createPostingFixture,
  eventsOf,
  finishJob,
  photoUpdate,
  postById,
  runPublishJob,
  send,
  textUpdate,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_600_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_600_000_002, languageCode: "en", username: "owner" });
/** Post text fixture: it must never appear in a log line. */
const SECRET = "LIFECYCLE-SECRET-TEXT";

let lines: string[] = [];
const logger: Logger = createLogger({
  level: "debug",
  version: "test",
  destination: { write: (chunk: string) => void lines.push(chunk) },
});
let i18n: I18n;
let clock: ManualClock;
let fx: PostingFixture;
let marker: string;

const en = (key: string, params?: Record<string, string | number>) => i18n.t("en", key, params);
const db = () => fx.db();
const lifecycle = () => fx.posting.lifecycle;

/** Starts both processes with one connected chat of the given kind. */
async function setup(channelKind: "channel" | "forum" = "channel"): Promise<void> {
  fx = await createPostingFixture({ logger, clock, owner: OWNER, adminId: ADMIN.id, channelKind });
}

/** A text draft whose options are replaced by `options` before publishing. */
async function draftWith(options: PostOptions, user: User = OWNER): Promise<PostRow> {
  const draft = await fx.draftFrom(user, textUpdate(user, `${SECRET} ${marker}`));
  return setOptions(draft, options);
}

async function setOptions(post: PostRow, options: PostOptions): Promise<PostRow> {
  await db()
    .update(posts)
    .set({ options: { ...post.options, ...options } })
    .where(eq(posts.id, post.id));
  return postById(db(), post.id);
}

/** Publishes now through the draft menu and the real `publish` job. */
async function publish(post: PostRow): Promise<PostRow> {
  await pressButton(fx.env, fx.bot, OWNER, `p|${post.number}|nowok`);
  await runPublishJob(fx.posting, post.id);
  return postById(db(), post.id);
}

/** Promotes a delayed `post-lifecycle` job and waits for its result. */
async function runDelayed(jobId: string): Promise<unknown> {
  const job = (await lifecycle().getJob(jobId)) as Job | undefined;
  expect(job, `job ${jobId}`).toBeDefined();
  expect(await job?.getState()).toBe("delayed");
  return finishJob(lifecycle(), fx.posting.lifecycleEvents, jobId);
}

/** Waits for a job that runs right away (delay 0). */
const runNow = (jobId: string) => finishJob(lifecycle(), fx.posting.lifecycleEvents, jobId);

function chatCalls(method: string) {
  return fx.fake
    .calls({ botId: fx.bot.id, method })
    .filter((call) => Number(call.params.chat_id) === fx.channel.telegramChatId);
}

/** `yyyyLLdd` of tomorrow in the channel time zone. */
function tomorrow(): string {
  return DateTime.fromMillis(clock.nowMs(), { zone: fx.channel.timezone })
    .plus({ days: 1 })
    .toFormat("yyyyLLdd");
}

async function scheduleTomorrow(post: PostRow, time: string): Promise<void> {
  await pressButton(fx.env, fx.bot, OWNER, `p|${post.number}|sch`);
  await pressButton(fx.env, fx.bot, OWNER, `p|${post.number}|d.${tomorrow()}`);
  await pressButton(fx.env, fx.bot, OWNER, `p|${post.number}|t.${tomorrow()}.${time}`);
}

async function lifecycleJobsOf(postId: string): Promise<Job[]> {
  const jobs = (await lifecycle().getJobs([
    "delayed",
    "waiting",
    "active",
    "prioritized",
  ])) as Job[];
  return jobs.filter((job) => (job.data as { postId?: string }).postId === postId);
}

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
});

beforeEach(() => {
  lines = [];
  marker = `MARK${randomBytes(6).toString("hex")}`;
  clock = createManualClock(Date.now());
});

afterEach(async () => {
  await fx.close();
  const leaked = lines.filter((line) => line.includes(SECRET) || line.includes(marker));
  if (leaked.length > 0) console.error(lines.join(""));
  // Post content must never reach the logs.
  expect(leaked).toEqual([]);
});

afterAll(() => {
  lines = [];
});

describe("pin, unpin and delete", () => {
  beforeEach(() => setup());

  it("custom duration cancel returns to the post settings", async () => {
    const post = await draftWith({});
    await pressButton(fx.env, fx.bot, OWNER, `po|${post.number}|menu`);
    await pressButton(fx.env, fx.bot, OWNER, `po|${post.number}|dl.c`);
    expect(lastButtons(fx.env, fx.bot, OWNER)).toContain(`po|${post.number}|drx`);

    await pressButton(fx.env, fx.bot, OWNER, `po|${post.number}|drx`);
    expect(botTexts(fx.env, fx.bot, OWNER).at(-1) ?? "").toContain(
      en("posts-settings-title", { postNo: post.number }),
    );
    expect(lastButtons(fx.env, fx.bot, OWNER)).toContain(`po|${post.number}|back`);
  });

  it("1. pin + unpin 720: pins the first message, then unpins it", async () => {
    const post = await publish(await draftWith({ pin: true, unpinAfterMinutes: 720 }));
    expect(await lifecycle().getJob(`unpin-${post.id}`)).toBeDefined();
    expect(await runNow(`pin-${post.id}`)).toEqual({ done: true });
    const pins = chatCalls("pinChatMessage");
    expect(pins).toHaveLength(1);
    expect(pins[0]?.params.message_id).toBe(post.messageIds[0]);

    expect(await runDelayed(`unpin-${post.id}`)).toEqual({ done: true });
    expect(chatCalls("unpinChatMessage")).toHaveLength(1);
    const row = await postById(db(), post.id);
    expect(row.pinnedAt).not.toBeNull();
    expect(row.unpinnedAt).not.toBeNull();
  });

  it("2. delete 1440 on an album of three photos: one deleteMessages, unpin removed", async () => {
    const group = `g${randomBytes(4).toString("hex")}`;
    await send(fx.env, fx.bot, photoUpdate(OWNER, { mediaGroupId: group, caption: SECRET }));
    await send(fx.env, fx.bot, photoUpdate(OWNER, { mediaGroupId: group }));
    await send(fx.env, fx.bot, photoUpdate(OWNER, { mediaGroupId: group }));
    // The database is fresh: the album is its only post.
    const draft = await waitFor(async () => (await db().select().from(posts))[0] ?? null);
    const post = await publish(
      await setOptions(draft, { pin: true, unpinAfterMinutes: 720, deleteAfterMinutes: 1440 }),
    );
    expect(post.messageIds).toHaveLength(3);
    await runNow(`pin-${post.id}`);

    expect(await runDelayed(`delete-${post.id}`)).toEqual({ done: true });
    const deletes = chatCalls("deleteMessages");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.params.message_ids).toEqual(post.messageIds);
    expect((await postById(db(), post.id)).status).toBe("deleted");
    expect(await lifecycle().getJob(`unpin-${post.id}`)).toBeUndefined();
  });

  it("3. delete 4320 becomes a reminder; «Deleted manually» marks the post deleted", async () => {
    const post = await publish(await draftWith({ deleteAfterMinutes: 4320 }));
    expect(await lifecycle().getJob(`delete-${post.id}`)).toBeUndefined();
    expect(await runDelayed(`delete-reminder-${post.id}`)).toEqual({ done: true });

    expect(botTexts(fx.env, fx.bot, OWNER).at(-1)).toBe(
      en("posts-lifecycle-delete-reminder", { postNo: post.number, channel: "Main" }),
    );
    expect(lastButtons(fx.env, fx.bot, OWNER)).toEqual([
      `pl|${post.number}|done`,
      `pl|${post.number}|later`,
    ]);
    await pressButton(fx.env, fx.bot, OWNER, `pl|${post.number}|done`);
    expect((await postById(db(), post.id)).status).toBe("deleted");
    expect(chatCalls("deleteMessage")).toHaveLength(0);
  });

  it("4. a delete job run after 48 h does not delete and schedules a reminder", async () => {
    const post = await publish(await draftWith({ deleteAfterMinutes: 1440 }));
    clock.advance(48 * HOUR_MS);
    expect(await runDelayed(`delete-${post.id}`)).toEqual({ done: true });
    expect(chatCalls("deleteMessage")).toHaveLength(0);
    expect(await lifecycle().getJob(`delete-reminder-${post.id}`)).toBeDefined();
    expect(await eventsOf(db(), post.id)).toContain("delete_converted_to_reminder");
  });

  it("5. Telegram «message can't be deleted» turns the delete into a reminder", async () => {
    const post = await publish(await draftWith({ deleteAfterMinutes: 60 }));
    fx.fake.injectError({
      method: "deleteMessage",
      botId: fx.bot.id,
      errorCode: 400,
      description: "Bad Request: message can't be deleted",
    });
    expect(await runDelayed(`delete-${post.id}`)).toEqual({ done: true });
    expect(await lifecycle().getJob(`delete-reminder-${post.id}`)).toBeDefined();
    expect((await postById(db(), post.id)).status).toBe("published");
  });

  it("6. rights lost: the pin job fails once, notifies the editor, never pins", async () => {
    setBotMember(fx.env, fx.bot, fx.channel.telegramChatId, "administrator", [
      "can_post_messages",
      "can_delete_messages",
    ]);
    // Past the rights cache, so the publish job reads the new member record.
    clock.advance(11 * MINUTE_MS);
    const post = await publish(await draftWith({ pin: true }));
    expect(post.status).toBe("published");
    expect(await runNow(`pin-${post.id}`)).toEqual({ failed: "rights_missing" });

    expect(chatCalls("pinChatMessage")).toHaveLength(0);
    expect((await eventsOf(db(), post.id)).filter((type) => type === "lifecycle_failed")).toEqual([
      "lifecycle_failed",
    ]);
    const notice = en("posts-lifecycle-rights-missing", { channel: "Main", rights: "pin" });
    expect(botTexts(fx.env, fx.bot, OWNER).filter((text) => text === notice)).toHaveLength(1);
  });

  it("7. running the pin job twice pins once", async () => {
    const post = await publish(await draftWith({ pin: true }));
    expect(await runNow(`pin-${post.id}`)).toEqual({ done: true });
    await scheduleJob(
      lifecycle(),
      "pin",
      { postId: post.id },
      { jobId: `pin-${post.id}`, delayMs: 0 },
    );
    expect(await runNow(`pin-${post.id}`)).toEqual({ skipped: "not_applicable" });
    expect(chatCalls("pinChatMessage")).toHaveLength(1);
  });

  it("8. cancelling a scheduled post leaves no publish or follow-up jobs", async () => {
    const draft = await draftWith({
      pin: true,
      deleteAfterMinutes: 1440,
      repeat: { kind: "every_hours", hours: 2 },
    });
    await scheduleTomorrow(draft, "1100");
    expect(await fx.posting.publish.getJob(`publish-${draft.id}`)).toBeDefined();

    await pressButton(fx.env, fx.bot, OWNER, `p|${draft.number}|cx`);
    await pressButton(fx.env, fx.bot, OWNER, `p|${draft.number}|cxok`);
    expect((await postById(db(), draft.id)).status).toBe("cancelled");
    expect(await fx.posting.publish.getJob(`publish-${draft.id}`)).toBeUndefined();
    expect(await lifecycleJobsOf(draft.id)).toEqual([]);
    expect(await lifecycle().getJobScheduler(`repeat-${draft.id}`)).toBeUndefined();
  });
});

describe("recurring posts", () => {
  beforeEach(() => setup());

  /** The scheduler's next delayed run other than `previousId`. */
  function nextRun(previousId?: string): Promise<Job> {
    return waitFor(async () => {
      const jobs = (await lifecycle().getJobs(["delayed"])) as Job[];
      return jobs.find((job) => job.name === "repeat-run" && job.id !== previousId) ?? null;
    });
  }

  async function children(parentId: string): Promise<PostRow[]> {
    return db().select().from(posts).where(eq(posts.parentPostId, parentId));
  }

  async function runSlot(job: Job, parentId: string, expected: number): Promise<void> {
    // The child's publish time is the planned slot; the clock reaches it first.
    clock.set(job.timestamp + (job.opts.delay ?? 0));
    await job.promote();
    await job.waitUntilFinished(fx.posting.lifecycleEvents, 10_000);
    await waitFor(async () => {
      const rows = await children(parentId);
      return rows.length === expected && rows.every((row) => row.status === "published");
    });
  }

  it("9. every 2 hours with maxCount 2: two children, then the scheduler is removed", async () => {
    const parent = await publish(
      await draftWith({ repeat: { kind: "every_hours", hours: 2, maxCount: 2 } }),
    );
    expect(await lifecycle().getJobScheduler(`repeat-${parent.id}`)).toBeDefined();

    const first = await nextRun();
    await runSlot(first, parent.id, 1);
    const second = await nextRun(first.id);
    await runSlot(second, parent.id, 2);

    const rows = await children(parent.id);
    expect(rows.map((row) => row.parentPostId)).toEqual([parent.id, parent.id]);
    expect(new Set(rows.map((row) => row.repeatSlotAt?.getTime())).size).toBe(2);
    // The parent and each child were sent exactly once.
    expect(chatCalls("sendMessage")).toHaveLength(3);
    expect(await lifecycle().getJobScheduler(`repeat-${parent.id}`)).toBeUndefined();
  });
});

describe("send options and forum topics", () => {
  beforeEach(() => setup("forum"));

  async function addTopic(threadId: number): Promise<void> {
    await db().insert(channelTopics).values({
      channelId: fx.channel.id,
      tenantId: fx.channel.tenantId,
      threadId,
      name: "News",
    });
  }

  it("10. silent, protected, forum topic 42 reach sendMessage", async () => {
    await addTopic(42);
    await publish(await draftWith({ silent: true, protect: true, topicThreadId: 42 }));
    const sent = chatCalls("sendMessage");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.params).toMatchObject({
      disable_notification: true,
      protect_content: true,
      message_thread_id: 42,
    });
  });

  it("11. a deleted forum topic fails the post and forgets the topic", async () => {
    await addTopic(42);
    const draft = await draftWith({ topicThreadId: 42 });
    // Injected after the draft menu, so only the channel send fails.
    fx.fake.injectError({
      method: "sendMessage",
      botId: fx.bot.id,
      errorCode: 400,
      description: "Bad Request: message thread not found",
    });
    const post = await publish(draft);
    expect(post.status).toBe("failed");
    expect(post.lastErrorCode).toBe("topic_unavailable");
    const topics = await db()
      .select()
      .from(channelTopics)
      .where(and(eq(channelTopics.channelId, fx.channel.id), eq(channelTopics.threadId, 42)));
    expect(topics).toEqual([]);
    expect(botTexts(fx.env, fx.bot, OWNER).at(-1)).toBe(
      en("posts-topic-not-found", { postNo: post.number }),
    );
  });
});

describe("batch editing", () => {
  beforeEach(() => setup());

  it("12. batch shift +60 moves three publish jobs by one hour", async () => {
    const drafts: PostRow[] = [];
    for (const time of ["1100", "1200", "1300"]) {
      const draft = await draftWith({});
      await scheduleTomorrow(draft, time);
      drafts.push(draft);
    }
    const delayOf = async (postId: string) => {
      const job = (await fx.posting.publish.getJob(`publish-${postId}`)) as Job | undefined;
      if (!job) throw new Error(`no publish job for ${postId}`);
      return job.opts.delay ?? 0;
    };
    const before = await Promise.all(drafts.map((draft) => delayOf(draft.id)));

    const channelNo = fx.channel.number;
    await pressButton(fx.env, fx.bot, OWNER, `bm|${channelNo}|0`);
    for (const draft of drafts) await pressButton(fx.env, fx.bot, OWNER, `bt|${draft.number}|0`);
    await pressButton(fx.env, fx.bot, OWNER, `ba|${channelNo}|sh.60`);

    const after = await Promise.all(drafts.map((draft) => delayOf(draft.id)));
    expect(after).toEqual(before.map((delay) => delay + 60 * MINUTE_MS));
    // The result is sent, then the content plan page is shown again.
    expect(botTexts(fx.env, fx.bot, OWNER)).toContain(
      en("posts-batch-result", { changed: 3, skipped: 0 }),
    );
    for (const draft of drafts) expect(await eventsOf(db(), draft.id)).toContain("batch_shift");
  });
});
