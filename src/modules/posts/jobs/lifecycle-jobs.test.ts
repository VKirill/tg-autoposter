import type { Job, Queue } from "bullmq";
import { DelayedError } from "bullmq";
import { Api } from "grammy";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "../../../infrastructure/logger/index.js";
import type { BotRateLimiter, RateLimitDecision } from "../../../infrastructure/queue/index.js";
import {
  createManualClock,
  DomainError,
  err,
  HOUR_MS,
  ok,
  type ManualClock,
} from "../../../shared/index.js";
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import type { LifecycleChange, LifecycleStore } from "../repositories/lifecycle-store.js";
import type { PostRow } from "../schema.js";
import type { PostNotifier } from "../services/post-notifier.js";
import { createLifecycleJobHandlers, type LifecycleJobName } from "./lifecycle-jobs.js";

const logger = createLogger({ level: "silent", version: "test" });
const PUBLISHED_AT = new Date("2026-03-01T10:00:00Z");

function makePost(overrides: Partial<PostRow> = {}): PostRow {
  return {
    id: "6f8b1c1e-0000-4000-8000-000000000001",
    tenantId: "tenant-1",
    number: 7,
    noteId: null,
    channelId: "channel-1",
    kind: "regular",
    status: "published",
    publishAt: PUBLISHED_AT,
    publishedAt: PUBLISHED_AT,
    messageIds: [501],
    options: { pin: true },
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

const CHANNEL: ChannelView = {
  id: "channel-1",
  tenantId: "tenant-1",
  botId: "bot-1",
  number: 1,
  telegramChatId: -1001234567890,
  kind: "channel",
  title: "Main",
  username: null,
  timezone: "UTC",
  isActive: true,
  deactivatedReason: null,
  discussionChatId: null,
  rights: {} as ChannelView["rights"],
  rightsCheckedAt: PUBLISHED_AT,
  settings: { requireErid: false },
};

/** In-memory `LifecycleStore` with the same "set once" rule as the database one. */
function memoryStore(initial: PostRow) {
  let post = initial;
  const events: { type: string; details?: unknown }[] = [];
  const store: LifecycleStore = {
    load: () => Promise.resolve(post),
    record(_post, change: LifecycleChange, at) {
      const column = {
        pinned: "pinnedAt",
        unpinned: "unpinnedAt",
        deleted: "deletedAt",
        reminded: "deleteRemindedAt",
      } as const;
      const key = column[change.kind];
      if (post[key] !== null) return Promise.resolve(null);
      post = { ...post, [key]: at, ...(change.kind === "deleted" ? { status: "deleted" } : {}) };
      const type =
        change.kind === "deleted"
          ? { job: "deleted", manual: "deleted_manually", external: "deleted_externally" }[
              change.source
            ]
          : { pinned: "pinned", unpinned: "unpinned", reminded: "delete_reminder_sent" }[
              change.kind
            ];
      events.push({ type });
      return Promise.resolve(post);
    },
    event(_post, type, details) {
      events.push({ type, details });
      return Promise.resolve();
    },
  };
  return { store, events, current: () => post };
}

/** Queue stand-in for `scheduleJob`/`removeJob`: jobs by id with a state. */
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
      jobs.set(opts.jobId, {
        name,
        delay: opts.delay,
        state: opts.delay > 0 ? "delayed" : "waiting",
      });
      return Promise.resolve({});
    },
  };
  return { queue: queue as unknown as Queue, jobs };
}

interface Scripted {
  ok: false;
  error_code: number;
  description: string;
}

function scriptedApi() {
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  const failures = new Map<string, Scripted>();
  const api = new Api("1:test");
  api.config.use((_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    const failure = failures.get(method);
    // The transformer stands in for the HTTP call, so it returns raw Bot API answers.
    return Promise.resolve((failure ?? { ok: true, result: true }) as never);
  });
  return {
    api,
    calls,
    fail: (method: string, error_code: number, description: string) =>
      failures.set(method, { ok: false, error_code, description }),
  };
}

let clock: ManualClock;
let notify: ReturnType<typeof vi.fn>;
let decision: RateLimitDecision;
let rightsOk: boolean;

function setup(post: PostRow) {
  const mem = memoryStore(post);
  const q = memoryQueue();
  const tg = scriptedApi();
  const channels = {
    requireRights: () =>
      Promise.resolve(
        rightsOk
          ? ok(CHANNEL)
          : err(
              new DomainError("channel_rights_missing", "channels-error-rights-missing", {
                missing: "pin",
              }),
            ),
      ),
    getChannel: () => Promise.resolve(CHANNEL),
  } as unknown as ChannelsApi;
  const notifier: PostNotifier = { notifyEditor: notify as PostNotifier["notifyEditor"] };
  const rateLimiter: BotRateLimiter = {
    acquire: () => Promise.resolve(decision),
  } as BotRateLimiter;
  const handlers = createLifecycleJobHandlers({
    store: mem.store,
    queue: q.queue,
    channels,
    getBotApi: () => Promise.resolve({ api: tg.api } as never),
    rateLimiter,
    notifier,
    clock,
    logger,
  });
  const run = (name: LifecycleJobName) => {
    const job = {
      id: `${name}-${post.id}`,
      data: { postId: post.id },
      moveToDelayed: vi.fn((_until: number, _token?: string) => Promise.resolve()),
    };
    return { job, result: handlers[name](job as unknown as Job, "token") };
  };
  return { ...mem, ...q, tg, run };
}

beforeEach(() => {
  clock = createManualClock(PUBLISHED_AT.getTime() + HOUR_MS);
  notify = vi.fn(() => Promise.resolve(true));
  decision = { ok: true } as RateLimitDecision;
  rightsOk = true;
});

describe("pin", () => {
  it("pins the first message once, with the silent flag", async () => {
    const env = setup(makePost({ options: { pin: true, silent: true }, messageIds: [501, 502] }));
    expect(await env.run("pin").result).toEqual({ done: true });
    expect(env.tg.calls).toEqual([
      {
        method: "pinChatMessage",
        payload: { chat_id: CHANNEL.telegramChatId, message_id: 501, disable_notification: true },
      },
    ]);
    expect(env.current().pinnedAt).toEqual(clock.now());
    expect(await env.run("pin").result).toEqual({ skipped: "not_applicable" });
    expect(env.tg.calls).toHaveLength(1);
  });

  it("defers through the rate limiter", async () => {
    decision = { ok: false, waitMs: 1500 } as RateLimitDecision;
    const env = setup(makePost());
    const { job, result } = env.run("pin");
    await expect(result).rejects.toBeInstanceOf(DelayedError);
    const until = job.moveToDelayed.mock.calls[0]?.[0] as number;
    expect(until - Date.now()).toBeGreaterThan(1000);
    expect(until - Date.now()).toBeLessThanOrEqual(1500);
    expect(env.tg.calls).toHaveLength(0);
  });

  it("missing rights fail once with a notice and no Telegram call", async () => {
    rightsOk = false;
    const env = setup(makePost());
    expect(await env.run("pin").result).toEqual({ failed: "rights_missing" });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[2]).toBe("posts-lifecycle-rights-missing");
    expect(env.events).toEqual([
      { type: "lifecycle_failed", details: { step: "pin", missing: "pin" } },
    ]);
    expect(env.tg.calls).toHaveLength(0);
  });

  it("5xx is rethrown for a BullMQ retry", async () => {
    const env = setup(makePost());
    env.tg.fail("pinChatMessage", 502, "Bad Gateway");
    await expect(env.run("pin").result).rejects.toMatchObject({ error_code: 502 });
    expect(env.current().pinnedAt).toBeNull();
  });

  it("another 400 fails without retry", async () => {
    const env = setup(makePost());
    env.tg.fail("pinChatMessage", 400, "Bad Request: CHAT_NOT_MODIFIED");
    expect(await env.run("pin").result).toEqual({ failed: "telegram_rejected" });
    expect(notify.mock.calls[0]?.[2]).toBe("posts-lifecycle-failed");
  });
});

describe("unpin", () => {
  it("treats 'not pinned' as success", async () => {
    const env = setup(makePost({ pinnedAt: PUBLISHED_AT }));
    env.tg.fail("unpinChatMessage", 400, "Bad Request: message is not pinned");
    expect(await env.run("unpin").result).toEqual({ done: true });
    expect(env.current().unpinnedAt).toEqual(clock.now());
  });

  it("skips a post that was never pinned", async () => {
    const env = setup(makePost());
    expect(await env.run("unpin").result).toEqual({ skipped: "not_applicable" });
  });
});

describe("delete", () => {
  it("deletes a single message and removes the unpin job", async () => {
    const env = setup(makePost({ pinnedAt: PUBLISHED_AT }));
    env.jobs.set(`unpin-${makePost().id}`, { name: "unpin", delay: 1000, state: "delayed" });
    expect(await env.run("delete").result).toEqual({ done: true });
    expect(env.tg.calls.map((c) => c.method)).toEqual(["deleteMessage"]);
    expect(env.current().status).toBe("deleted");
    expect(env.jobs.has(`unpin-${makePost().id}`)).toBe(false);
    expect(notify.mock.calls[0]?.[2]).toBe("posts-lifecycle-deleted");
    expect(await env.run("delete").result).toEqual({ skipped: "not_applicable" });
    expect(env.tg.calls).toHaveLength(1);
  });

  it("deletes an album with one deleteMessages call", async () => {
    const env = setup(makePost({ messageIds: [1, 2, 3] }));
    await env.run("delete").result;
    expect(env.tg.calls).toEqual([
      {
        method: "deleteMessages",
        payload: { chat_id: CHANNEL.telegramChatId, message_ids: [1, 2, 3] },
      },
    ]);
  });

  it("after 48 h turns into a reminder without calling Telegram", async () => {
    clock.set(PUBLISHED_AT.getTime() + 48 * HOUR_MS + 60_000);
    const env = setup(makePost());
    expect(await env.run("delete").result).toEqual({ done: true });
    expect(env.tg.calls).toHaveLength(0);
    expect(env.jobs.get(`delete-reminder-${makePost().id}`)?.state).toBe("waiting");
    expect(env.events.map((e) => e.type)).toEqual(["delete_converted_to_reminder"]);
  });

  it("'message can't be deleted' turns into a reminder", async () => {
    const env = setup(makePost());
    env.tg.fail("deleteMessage", 400, "Bad Request: message can't be deleted");
    expect(await env.run("delete").result).toEqual({ done: true });
    expect(env.jobs.has(`delete-reminder-${makePost().id}`)).toBe(true);
    expect(env.current().status).toBe("published");
  });

  it("'message to delete not found' records an external delete", async () => {
    const env = setup(makePost());
    env.tg.fail("deleteMessage", 400, "Bad Request: message to delete not found");
    expect(await env.run("delete").result).toEqual({ done: true });
    expect(env.current().status).toBe("deleted");
    expect(env.events.map((e) => e.type)).toEqual(["deleted_externally"]);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("delete-reminder", () => {
  it("sends the reminder with buttons and records it", async () => {
    const env = setup(makePost());
    expect(await env.run("delete-reminder").result).toEqual({ done: true });
    const [, , key, params, extra] = notify.mock.calls[0] ?? [];
    expect(key).toBe("posts-lifecycle-delete-reminder");
    expect(params).toEqual({ postNo: 7, channel: "Main" });
    const markup = (extra as { reply_markup: (t: (k: string) => string) => unknown }).reply_markup(
      (k) => k,
    );
    expect(markup).toEqual({
      inline_keyboard: [
        [{ text: "posts-lifecycle-open-post", url: "https://t.me/c/1234567890/501" }],
        [
          { text: "posts-lifecycle-deleted-manually", callback_data: "pl|7|done" },
          { text: "posts-lifecycle-remind-tomorrow", callback_data: "pl|7|later" },
        ],
      ],
    });
    expect(env.current().deleteRemindedAt).toEqual(clock.now());
  });

  it("an unreachable editor is skipped", async () => {
    notify = vi.fn(() => Promise.resolve(false));
    const env = setup(makePost());
    expect(await env.run("delete-reminder").result).toEqual({ skipped: "editor_unreachable" });
    expect(env.current().deleteRemindedAt).toBeNull();
  });
});
