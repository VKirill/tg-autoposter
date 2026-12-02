import type { Queue } from "bullmq";
import { beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../../../infrastructure/db/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import { createManualClock, HOUR_MS, MINUTE_MS, type ManualClock } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { LifecycleStore } from "../repositories/lifecycle-store.js";
import type { PostRow } from "../schema.js";
import { createLifecycleService } from "./lifecycle-service.js";

const logger = createLogger({ level: "silent", version: "test" });
const PUBLISHED_AT = new Date("2026-03-01T10:00:00Z");
const ID = "6f8b1c1e-0000-4000-8000-000000000002";

function makePost(overrides: Partial<PostRow> = {}): PostRow {
  return {
    id: ID,
    tenantId: "tenant-1",
    number: 3,
    noteId: null,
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

/** BullMQ-like queue: `add` ignores an existing id, as BullMQ does. */
function memoryQueue() {
  const jobs = new Map<string, { name: string; delay: number; state: string }>();
  const queue = {
    getJob(id: string) {
      const job = jobs.get(id);
      if (!job) return Promise.resolve(undefined);
      return Promise.resolve({
        getState: () => Promise.resolve(job.state),
        remove: () => {
          jobs.delete(id);
          return Promise.resolve();
        },
      });
    },
    add(name: string, _data: unknown, opts: { jobId: string; delay: number }) {
      if (!jobs.has(opts.jobId)) {
        jobs.set(opts.jobId, {
          name,
          delay: opts.delay,
          state: opts.delay > 0 ? "delayed" : "waiting",
        });
      }
      return Promise.resolve({});
    },
  };
  return { queue: queue as unknown as Queue, jobs };
}

let clock: ManualClock;
let env: ReturnType<typeof memoryQueue>;

function service() {
  return createLifecycleService({
    db: {} as Database,
    store: {} as LifecycleStore,
    queue: env.queue,
    channels: {} as ChannelsApi,
    clock,
    logger,
  });
}

beforeEach(() => {
  clock = createManualClock(PUBLISHED_AT);
  env = memoryQueue();
});

describe("scheduleFollowUps", () => {
  it("pin + unpin 12 h + delete 24 h → three jobs, no reminder", async () => {
    await service().scheduleFollowUps(
      makePost({ options: { pin: true, unpinAfterMinutes: 720, deleteAfterMinutes: 1440 } }),
    );
    expect(Object.fromEntries([...env.jobs].map(([id, job]) => [id, job.delay]))).toEqual({
      [`pin-${ID}`]: 0,
      [`unpin-${ID}`]: 12 * HOUR_MS,
      [`delete-${ID}`]: 24 * HOUR_MS,
    });
  });

  it("a delete after 48 h schedules only a reminder", async () => {
    await service().scheduleFollowUps(makePost({ options: { deleteAfterMinutes: 4320 } }));
    expect([...env.jobs.keys()]).toEqual([`delete-reminder-${ID}`]);
  });

  it("skips steps that already happened and posts not yet published", async () => {
    await service().scheduleFollowUps(makePost({ options: { pin: true }, pinnedAt: PUBLISHED_AT }));
    await service().scheduleFollowUps(makePost({ status: "scheduled", options: { pin: true } }));
    expect(env.jobs.size).toBe(0);
  });

  it("a late publish fires overdue follow-ups at once", async () => {
    clock.set(PUBLISHED_AT.getTime() + 2 * HOUR_MS);
    await service().scheduleFollowUps(makePost({ options: { deleteAfterMinutes: 60 } }));
    expect(env.jobs.get(`delete-${ID}`)?.delay).toBe(0);
  });

  it("a second reminder after a completed one is delayed again", async () => {
    env.jobs.set(`delete-reminder-${ID}`, {
      name: "delete-reminder",
      delay: 0,
      state: "completed",
    });
    clock.set(PUBLISHED_AT.getTime() + 30 * MINUTE_MS);
    await service().scheduleFollowUps(makePost({ options: { deleteAfterMinutes: 4320 } }));
    expect(env.jobs.get(`delete-reminder-${ID}`)?.state).toBe("delayed");
  });
});

describe("syncFollowUps and cancelFollowUps", () => {
  it("pin turned off on a pinned post unpins now", async () => {
    env.jobs.set(`unpin-${ID}`, { name: "unpin", delay: 5000, state: "delayed" });
    await service().syncFollowUps(makePost({ options: { pin: false }, pinnedAt: PUBLISHED_AT }));
    expect(env.jobs.get(`unpin-${ID}`)).toEqual({ name: "unpin", delay: 0, state: "waiting" });
  });

  it("cancel removes pending jobs and leaves an active one", async () => {
    env.jobs.set(`pin-${ID}`, { name: "pin", delay: 0, state: "active" });
    env.jobs.set(`delete-${ID}`, { name: "delete", delay: 1000, state: "delayed" });
    await service().cancelFollowUps(ID);
    expect([...env.jobs.keys()]).toEqual([`pin-${ID}`]);
  });
});
