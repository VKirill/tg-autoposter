import type { Redis } from "ioredis";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "../../../infrastructure/logger/index.js";
import {
  createManualClock,
  DomainError,
  err,
  HOUR_MS,
  ok,
  type ManualClock,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostRow } from "../schema.js";
import { BATCH_LIMIT, createBatchSelection } from "./batch-selection.js";
import { createBatchService } from "./batch-service.js";

const logger = createLogger({ level: "silent", version: "test" });
const NOW = new Date("2026-03-10T09:00:00Z");
const OWNER: TenantContext = { tenantId: "t", botId: "b", actorTelegramId: 1, role: "owner" };
const AUTHOR: TenantContext = { tenantId: "t", botId: "b", actorTelegramId: 2, role: "author" };

function makePost(number: number, overrides: Partial<PostRow> = {}): PostRow {
  return {
    id: `post-${number}`,
    tenantId: "t",
    number,
    noteId: "n",
    channelId: "c",
    kind: "regular",
    status: "scheduled",
    publishAt: new Date(NOW.getTime() + 2 * HOUR_MS),
    publishedAt: null,
    messageIds: [],
    options: {},
    editorTelegramUserId: 1,
    parentPostId: null,
    lastErrorCode: null,
    lastErrorAt: null,
    pinnedAt: null,
    unpinnedAt: null,
    deletedAt: null,
    deleteRemindedAt: null,
    repeatSlotAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

let clock: ManualClock;
let posts: Map<number, PostRow>;
let scheduleAt: ReturnType<typeof vi.fn>;
let cancel: ReturnType<typeof vi.fn>;
let updatePostOptions: ReturnType<typeof vi.fn>;
let events: string[];
let permissions: Set<string>;

function service() {
  return createBatchService({
    findPost: (_tenant, number) => Promise.resolve(posts.get(number) ?? null),
    recordEvent: (post, type) => {
      events.push(`${post.number}:${type}`);
      return Promise.resolve();
    },
    schedule: { scheduleAt, cancel } as never,
    lifecycle: { updatePostOptions } as never,
    channels: {
      requirePermission: (_t: TenantContext, _c: string, permission: string) =>
        Promise.resolve(
          permissions.has(permission) ? ok("author") : err(new DomainError("forbidden", "x")),
        ),
    } as unknown as Pick<ChannelsApi, "requirePermission">,
    clock,
    logger,
  });
}

beforeEach(() => {
  clock = createManualClock(NOW);
  posts = new Map([1, 2, 3].map((n) => [n, makePost(n)]));
  scheduleAt = vi.fn(() => Promise.resolve(ok({})));
  cancel = vi.fn(() => Promise.resolve(ok({})));
  updatePostOptions = vi.fn(() => Promise.resolve(ok({})));
  events = [];
  permissions = new Set(["schedule"]);
});

describe("batch apply", () => {
  it("shifts three scheduled posts by +60 minutes", async () => {
    const result = await service().apply(OWNER, [1, 2, 3], { kind: "shift", deltaMinutes: 60 });
    expect(result).toEqual({ changed: 3, skipped: [] });
    expect(scheduleAt).toHaveBeenCalledTimes(3);
    expect(scheduleAt.mock.calls[0]?.[2]).toEqual(new Date(NOW.getTime() + 3 * HOUR_MS));
    expect(events).toEqual(["1:batch_shift", "2:batch_shift", "3:batch_shift"]);
  });

  it("skips a published post, a missing one and a shift into the past", async () => {
    posts.set(2, makePost(2, { status: "published" }));
    const result = await service().apply(OWNER, [1, 2, 9], { kind: "shift", deltaMinutes: -180 });
    expect(result).toEqual({
      changed: 0,
      skipped: [
        { postNo: 1, reason: "in_past" },
        { postNo: 2, reason: "not_scheduled" },
        { postNo: 9, reason: "not_found" },
      ],
    });
    expect(scheduleAt).not.toHaveBeenCalled();
  });

  it("an author without edit_any skips other users' posts", async () => {
    posts.set(2, makePost(2, { editorTelegramUserId: 2 }));
    const result = await service().apply(AUTHOR, [1, 2], { kind: "shift", deltaMinutes: 30 });
    expect(result).toEqual({ changed: 1, skipped: [{ postNo: 1, reason: "forbidden" }] });
    expect(scheduleAt).toHaveBeenCalledTimes(1);
  });

  it("set-options with delete after 47:50 updates all", async () => {
    const result = await service().apply(OWNER, [1, 2, 3], {
      kind: "set-options",
      patch: { deleteAfterMinutes: 2870 },
    });
    expect(result.changed).toBe(3);
    expect(updatePostOptions.mock.calls.map((call) => call[2])).toEqual([
      { deleteAfterMinutes: 2870 },
      { deleteAfterMinutes: 2870 },
      { deleteAfterMinutes: 2870 },
    ]);
  });

  it("invalid options and thrown errors are reported per post", async () => {
    updatePostOptions = vi
      .fn()
      .mockResolvedValueOnce(err([{ code: "unpin_requires_pin" }]))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(ok({}));
    const result = await service().apply(OWNER, [1, 2, 3], {
      kind: "set-options",
      patch: { unpinAfterMinutes: 60 },
    });
    expect(result).toEqual({
      changed: 1,
      skipped: [
        { postNo: 1, reason: "invalid_options" },
        { postNo: 2, reason: "failed" },
      ],
    });
  });

  it("cancel cancels each post", async () => {
    const result = await service().apply(OWNER, [1, 3], { kind: "cancel" });
    expect(result.changed).toBe(2);
    expect(cancel.mock.calls.map((call) => call[1])).toEqual(["post-1", "post-3"]);
    expect(events).toEqual(["1:batch_cancel", "3:batch_cancel"]);
  });
});

/** The Redis set commands the selection uses, in memory. */
function memoryRedis() {
  const sets = new Map<string, Set<string>>();
  const ttl = new Map<string, number>();
  const get = (key: string) => sets.get(key) ?? new Set<string>();
  const redis = {
    sismember: (key: string, member: string) => Promise.resolve(get(key).has(member) ? 1 : 0),
    srem(key: string, member: string) {
      get(key).delete(member);
      return Promise.resolve(1);
    },
    sadd(key: string, member: string) {
      sets.set(key, get(key).add(member));
      return Promise.resolve(1);
    },
    scard: (key: string) => Promise.resolve(get(key).size),
    smembers: (key: string) => Promise.resolve([...get(key)]),
    expire(key: string, seconds: number) {
      ttl.set(key, seconds);
      return Promise.resolve(1);
    },
    del(key: string) {
      sets.delete(key);
      return Promise.resolve(1);
    },
  };
  return { redis: redis as unknown as Redis, ttl };
}

describe("batch selection", () => {
  it("refuses the 21st post, toggles off and expires after an hour", async () => {
    const { redis, ttl } = memoryRedis();
    const selection = createBatchSelection(redis, "bot-test", 7);
    for (let n = 1; n <= BATCH_LIMIT; n += 1) {
      expect(await selection.toggle(n)).toEqual({ ok: true, selected: true, count: n });
    }
    expect(await selection.toggle(21)).toEqual({ ok: false, reason: "limit_reached", count: 20 });
    expect(await selection.toggle(5)).toEqual({ ok: true, selected: false, count: 19 });
    expect(await selection.list()).not.toContain(5);
    expect(ttl.get("posts:batch:bot-test:7")).toBe(3600);
    await selection.clear();
    expect(await selection.list()).toEqual([]);
  });
});
