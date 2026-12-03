import type { Job, Queue } from "bullmq";
import { beforeEach, describe, expect, it } from "vitest";

import { createLogger } from "../../../infrastructure/logger/index.js";
import {
  createManualClock,
  DAY_MS,
  ok,
  type ManualClock,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostOptions } from "../models/post-options.js";
import type { RepeatStore } from "../repositories/repeat-store.js";
import type { PostRow } from "../schema.js";
import { createRepeatService } from "./repeat-service.js";

const logger = createLogger({ level: "silent", version: "test" });
const PUBLISHED_AT = new Date("2026-03-02T06:00:00Z"); // 09:00 in Moscow
const PARENT_ID = "6f8b1c1e-0000-4000-8000-0000000000aa";
const OWNER: TenantContext = {
  tenantId: "tenant-1",
  botId: "bot-1",
  actorTelegramId: 42,
  role: "owner",
};

function makePost(overrides: Partial<PostRow> = {}): PostRow {
  return {
    id: PARENT_ID,
    tenantId: "tenant-1",
    number: 5,
    noteId: "note-1",
    channelId: "channel-1",
    kind: "regular",
    status: "published",
    publishAt: PUBLISHED_AT,
    publishedAt: PUBLISHED_AT,
    messageIds: [10],
    options: {},
    editorTelegramUserId: 42,
    parentPostId: null,
    lastErrorCode: null,
    lastErrorAt: null,
    pinnedAt: null,
    unpinnedAt: null,
    deletedAt: null,
    deleteRemindedAt: null,
    repeatSlotAt: null,
    createdAt: PUBLISHED_AT,
    updatedAt: PUBLISHED_AT,
    ...overrides,
  };
}

function memoryStore(initial: PostRow[]) {
  const posts = new Map(initial.map((post) => [post.id, post]));
  let next = 100;
  const store: RepeatStore = {
    loadPost: (id) => Promise.resolve(posts.get(id) ?? null),
    findByNumber: (_tenant, number) =>
      Promise.resolve([...posts.values()].find((p) => p.number === number) ?? null),
    countChildren: (parentId) =>
      Promise.resolve([...posts.values()].filter((p) => p.parentPostId === parentId).length),
    saveOptions(post, options: PostOptions) {
      const row = { ...post, options };
      posts.set(post.id, row);
      return Promise.resolve(row);
    },
    createChild(parent, slot, now) {
      const existing = [...posts.values()].find(
        (p) => p.parentPostId === parent.id && p.repeatSlotAt?.getTime() === slot.getTime(),
      );
      if (existing) return Promise.resolve({ child: existing, created: false });
      next += 1;
      const child = makePost({
        id: `child-${next}`,
        number: next,
        status: "scheduled",
        publishAt: now,
        publishedAt: null,
        options: { ...parent.options, repeat: null },
        parentPostId: parent.id,
        repeatSlotAt: slot,
      });
      posts.set(child.id, child);
      return Promise.resolve({ child, created: true });
    },
  };
  return { store, posts };
}

function memoryQueue() {
  const schedulers = new Map<string, { repeat: Record<string, unknown>; name: string }>();
  const jobs = new Map<string, string>();
  const queue = {
    upsertJobScheduler(id: string, repeat: Record<string, unknown>, template: { name: string }) {
      schedulers.set(id, { repeat, name: template.name });
      return Promise.resolve({});
    },
    removeJobScheduler: (id: string) => Promise.resolve(schedulers.delete(id)),
    getJob: (id: string) =>
      Promise.resolve(
        jobs.has(id)
          ? {
              getState: () => Promise.resolve("completed"),
              remove: () => Promise.resolve(jobs.delete(id)),
            }
          : undefined,
      ),
    add(name: string, _data: unknown, opts: { jobId: string }) {
      jobs.set(opts.jobId, name);
      return Promise.resolve({});
    },
  };
  return { queue: queue as unknown as Queue, schedulers, jobs };
}

let clock: ManualClock;
let lifecycleQ: ReturnType<typeof memoryQueue>;
let publishQ: ReturnType<typeof memoryQueue>;

const channels = {
  getChannel: () => Promise.resolve({ timezone: "Europe/Moscow" }),
  requirePermission: () => Promise.resolve(ok("editor")),
} as unknown as ChannelsApi;

function setup(posts: PostRow[]) {
  const mem = memoryStore(posts);
  const service = createRepeatService({
    store: mem.store,
    queue: lifecycleQ.queue,
    publishQueue: publishQ.queue,
    channels,
    clock,
    logger,
  });
  return { ...mem, service };
}

/** A scheduler job planned for `at`, as BullMQ creates it. */
function runJob(at: Date, timestamp = at.getTime() - 5000): Job {
  return {
    id: `repeat-run-${at.getTime()}`,
    data: { postId: PARENT_ID },
    timestamp,
    opts: { delay: at.getTime() - timestamp },
  } as unknown as Job;
}

beforeEach(() => {
  clock = createManualClock(PUBLISHED_AT.getTime() + 1000);
  lifecycleQ = memoryQueue();
  publishQ = memoryQueue();
});

describe("setRepeat", () => {
  it("on a published post upserts repeat-<id> with the cron pattern and zone", async () => {
    const env = setup([makePost()]);
    const result = await env.service.setRepeat(OWNER, 5, {
      kind: "every_days",
      days: 1,
      time: "09:00",
    });
    expect(result.ok).toBe(true);
    expect(lifecycleQ.schedulers.get(`repeat-${PARENT_ID}`)).toEqual({
      name: "repeat-run",
      repeat: {
        pattern: "00 09 * * *",
        tz: "Europe/Moscow",
        startDate: new Date(PUBLISHED_AT.getTime() + 60_000),
      },
    });
  });

  it("null clears the rule and removes the scheduler", async () => {
    const env = setup([makePost({ options: { repeat: { kind: "every_hours", hours: 6 } } })]);
    lifecycleQ.schedulers.set(`repeat-${PARENT_ID}`, { repeat: {}, name: "repeat-run" });
    expect((await env.service.setRepeat(OWNER, 5, null)).ok).toBe(true);
    expect(lifecycleQ.schedulers.size).toBe(0);
    expect(env.posts.get(PARENT_ID)?.options.repeat).toBeNull();
  });

  it("refuses a rule on a child post and an invalid rule", async () => {
    const env = setup([makePost({ parentPostId: "other" })]);
    const child = await env.service.setRepeat(OWNER, 5, { kind: "every_hours", hours: 2 });
    expect(!child.ok && !Array.isArray(child.error) && child.error.code).toBe(
      "repeat_not_for_child",
    );

    const valid = setup([makePost()]);
    const bad = await valid.service.setRepeat(OWNER, 5, { kind: "every_hours", hours: 0 });
    expect(bad).toEqual({ ok: false, error: ["repeat_invalid_interval"] });
  });

  it("on a scheduled post saves the rule without a scheduler yet", async () => {
    const env = setup([makePost({ status: "scheduled", publishedAt: null })]);
    expect((await env.service.setRepeat(OWNER, 5, { kind: "every_hours", hours: 2 })).ok).toBe(
      true,
    );
    expect(lifecycleQ.schedulers.size).toBe(0);
  });
});

describe("runRepeat", () => {
  const daily = { kind: "every_days", days: 1, time: "09:00" } as const;

  it("creates one child per slot and enqueues its publish job", async () => {
    const env = setup([makePost({ options: { repeat: daily, pin: true } })]);
    const slot = new Date(PUBLISHED_AT.getTime() + DAY_MS);
    clock.set(slot);
    const first = await env.service.runRepeat(runJob(slot));
    expect(first).toMatchObject({ created: true });
    const childId = (first as { childPostId: string }).childPostId;
    const child = env.posts.get(childId);
    expect(child).toMatchObject({
      parentPostId: PARENT_ID,
      repeatSlotAt: slot,
      status: "scheduled",
      options: { pin: true, repeat: null },
    });
    expect([...publishQ.jobs.keys()]).toEqual([`publish-${childId}`]);

    // A retry of the same run (same timestamp) creates nothing new.
    const retry = await env.service.runRepeat(runJob(slot));
    expect(retry).toEqual({ created: false, childPostId: childId });
    expect([...env.posts.values()].filter((p) => p.parentPostId === PARENT_ID)).toHaveLength(1);
  });

  it("every 3 days skips the days in between", async () => {
    const env = setup([makePost({ options: { repeat: { ...daily, days: 3 } } })]);
    const day1 = new Date(PUBLISHED_AT.getTime() + DAY_MS);
    expect(await env.service.runRepeat(runJob(day1))).toEqual({ skipped: "not_due" });
    const day3 = new Date(PUBLISHED_AT.getTime() + 3 * DAY_MS);
    expect(await env.service.runRepeat(runJob(day3))).toMatchObject({ created: true });
  });

  it("stops the scheduler when maxCount is reached", async () => {
    const env = setup([makePost({ options: { repeat: { ...daily, maxCount: 2 } } })]);
    lifecycleQ.schedulers.set(`repeat-${PARENT_ID}`, { repeat: {}, name: "repeat-run" });
    await env.service.runRepeat(runJob(new Date(PUBLISHED_AT.getTime() + DAY_MS)));
    expect(lifecycleQ.schedulers.size).toBe(1);
    await env.service.runRepeat(runJob(new Date(PUBLISHED_AT.getTime() + 2 * DAY_MS)));
    expect(lifecycleQ.schedulers.size).toBe(0);
    expect(
      await env.service.runRepeat(runJob(new Date(PUBLISHED_AT.getTime() + 3 * DAY_MS))),
    ).toEqual({ skipped: "limit_reached" });
  });

  it("stops after `until`", async () => {
    const env = setup([makePost({ options: { repeat: { ...daily, until: "2026-03-03" } } })]);
    lifecycleQ.schedulers.set(`repeat-${PARENT_ID}`, { repeat: {}, name: "repeat-run" });
    const late = new Date(PUBLISHED_AT.getTime() + 3 * DAY_MS);
    clock.set(late);
    expect(await env.service.runRepeat(runJob(late))).toEqual({ skipped: "until_passed" });
    expect(lifecycleQ.schedulers.size).toBe(0);
  });

  it("a cancelled parent stops the series", async () => {
    const env = setup([makePost({ status: "cancelled", options: { repeat: daily } })]);
    lifecycleQ.schedulers.set(`repeat-${PARENT_ID}`, { repeat: {}, name: "repeat-run" });
    expect(await env.service.runRepeat(runJob(new Date(PUBLISHED_AT.getTime() + DAY_MS)))).toEqual({
      skipped: "parent_inactive",
    });
    expect(lifecycleQ.schedulers.size).toBe(0);
    expect(publishQ.jobs.size).toBe(0);
  });
});
