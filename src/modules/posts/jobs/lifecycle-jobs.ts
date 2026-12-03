import type { Job, Queue } from "bullmq";
import { GrammyError, type Api } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  deferJob,
  jobIdFor,
  removeJob,
  scheduleJob,
  type BotRateLimiter,
  type RateLimitChatType,
} from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import { HOUR_MS, MINUTE_MS, encodeCallbackData, type Clock } from "../../../shared/index.js";
import type {
  BotApiProvider,
  ChannelKind,
  ChannelsApi,
  ChannelView,
} from "../../channels/index.js";
import type { LifecycleStore } from "../repositories/lifecycle-store.js";
import type { PostRow } from "../schema.js";
import { messageLink, type PostNotifier } from "../services/post-notifier.js";
import type { ScheduleEvents } from "../services/schedule-events.js";

export const LIFECYCLE_JOBS = ["pin", "unpin", "delete", "delete-reminder"] as const;
export type LifecycleJobName = (typeof LIFECYCLE_JOBS)[number];

export interface LifecycleJobData {
  readonly postId: string;
}

export type LifecycleJobResult =
  | { readonly done: true }
  | { readonly skipped: "post_missing" | "not_applicable" | "editor_unreachable" }
  | { readonly failed: "rights_missing" | "telegram_rejected" };

export interface LifecycleJobDeps {
  readonly store: LifecycleStore;
  /** The `post-lifecycle` queue: conversions to reminders and unpin removal. */
  readonly queue: Queue;
  readonly channels: ChannelsApi;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  readonly notifier: PostNotifier;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Committed schedule changes; absent in isolated job unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

/** A delete job this late after publishing would hit Telegram's 48 h limit. */
export const LATE_DELETE_MS = 48 * HOUR_MS - MINUTE_MS;
const DELETE_CHUNK = 100;

/** Job id of a follow-up: `pin-<postId>`, `delete-reminder-<postId>`, … */
export function lifecycleJobId(name: LifecycleJobName, postId: string): string {
  return jobIdFor(name, postId);
}

function rateLimitChatType(kind: ChannelKind): RateLimitChatType {
  if (kind === "channel") return "channel";
  return kind === "group" ? "group" : "supergroup";
}

const isRejected = (error: unknown, pattern: RegExp): boolean =>
  error instanceof GrammyError && error.error_code === 400 && pattern.test(error.description);

/** 400/403 are final answers; 429, 5xx and network errors go back to BullMQ. */
const isFinalRejection = (error: unknown): error is GrammyError =>
  error instanceof GrammyError && (error.error_code === 400 || error.error_code === 403);

/** Whether the job still has work for this post. */
function applies(name: LifecycleJobName, post: PostRow): boolean {
  switch (name) {
    case "pin":
      return post.status === "published" && post.options.pin === true && post.pinnedAt === null;
    case "unpin":
      return post.pinnedAt !== null && post.unpinnedAt === null && post.deletedAt === null;
    case "delete":
      return post.status === "published" && post.deletedAt === null;
    case "delete-reminder":
      return post.status === "published";
  }
}

/** Handlers of the `post-lifecycle` follow-up jobs; each is safe to run twice. */
export function createLifecycleJobHandlers(
  deps: LifecycleJobDeps,
): Record<LifecycleJobName, (job: Job, token?: string) => Promise<LifecycleJobResult>> {
  const { store, clock } = deps;

  async function emitDeleted(row: PostRow): Promise<void> {
    if (!row.channelId || !deps.scheduleEvents) return;
    await deps.scheduleEvents.emit({
      tenantId: row.tenantId,
      channelId: row.channelId,
      postId: row.id,
      reason: "deleted",
    });
  }

  function handler(name: LifecycleJobName) {
    return async (job: Job, token?: string): Promise<LifecycleJobResult> => {
      const { postId } = job.data as LifecycleJobData;
      let log = childLogger(deps.logger, {
        jobId: job.id ?? "",
        queue: "post-lifecycle",
        name,
        postId,
      });
      const post = await store.load(postId);
      if (!post) {
        log.debug({ reason: "post_missing" }, "lifecycle job skipped");
        return { skipped: "post_missing" };
      }
      log = childLogger(log, { tenantId: post.tenantId, channelId: post.channelId });
      if (!applies(name, post) || !post.channelId || post.messageIds.length === 0) {
        log.debug({ reason: "not_applicable", status: post.status }, "lifecycle job skipped");
        return { skipped: "not_applicable" };
      }
      const tenant = { tenantId: post.tenantId };

      if (name === "delete-reminder") {
        const channel = await deps.channels.getChannel(tenant, post.channelId);
        if (!channel) return { skipped: "not_applicable" };
        return sendReminder(post, channel, log);
      }

      if (name === "delete") {
        const base = post.publishedAt ?? post.publishAt;
        if (base && clock.nowMs() - base.getTime() >= LATE_DELETE_MS) {
          return convertToReminder(post, log);
        }
      }

      const action = name === "delete" ? "delete" : "pin";
      const rights = await deps.channels.requireRights(tenant, post.channelId, [action]);
      if (!rights.ok) {
        const missing = String(rights.error.params.missing ?? action);
        log.warn({ missing: missing.split(","), step: name }, "lifecycle rights missing");
        await store.event(post, "lifecycle_failed", { step: name, missing });
        const channel = await deps.channels.getChannel(tenant, post.channelId);
        if (channel) {
          await deps.notifier.notifyEditor(post, channel, "posts-lifecycle-rights-missing", {
            channel: channel.title,
            rights: missing,
          });
        }
        return { failed: "rights_missing" };
      }
      const channel = rights.value;
      log = childLogger(log, { botId: channel.botId });

      const decision = await deps.rateLimiter.acquire(
        channel.botId,
        channel.telegramChatId,
        rateLimitChatType(channel.kind),
      );
      if (!decision.ok) {
        log.debug({ waitMs: decision.waitMs }, "lifecycle job deferred by rate limiter");
        return deferJob(job, token, decision.waitMs);
      }

      const handle = await deps.getBotApi(channel.botId);
      if (!handle) {
        log.warn({ code: "bot_unavailable" }, "lifecycle job skipped: bot unavailable");
        return { skipped: "not_applicable" };
      }

      try {
        switch (name) {
          case "pin":
            return await pin(handle.api, post, channel, log);
          case "unpin":
            return await unpin(handle.api, post, channel, log);
          case "delete":
            return await remove(handle.api, post, channel, log);
        }
      } catch (error) {
        if (!isFinalRejection(error)) {
          log.error({ ...describeTelegramError(error), step: name }, "lifecycle job failed");
          throw error;
        }
        const description = error.description;
        log.warn(
          { errorCode: error.error_code, description, step: name },
          "lifecycle step rejected",
        );
        await store.event(post, "lifecycle_failed", {
          step: name,
          errorCode: error.error_code,
        });
        await deps.notifier.notifyEditor(
          post,
          channel,
          "posts-lifecycle-failed",
          { postNo: post.number },
          { keyParams: { step: `posts-lifecycle-step-${name}` } },
        );
        return { failed: "telegram_rejected" };
      }
    };
  }

  async function pin(api: Api, post: PostRow, channel: ChannelView, log: Logger) {
    const messageId = post.messageIds[0] ?? 0;
    await api.pinChatMessage(channel.telegramChatId, messageId, {
      disable_notification: post.options.silent === true,
    });
    await store.record(post, { kind: "pinned" }, clock.now());
    log.info({ messageCount: 1 }, "post pinned");
    return { done: true } as const;
  }

  async function unpin(api: Api, post: PostRow, channel: ChannelView, log: Logger) {
    try {
      await api.unpinChatMessage(channel.telegramChatId, post.messageIds[0]);
    } catch (error) {
      // Already unpinned or gone: the goal is reached.
      if (!isRejected(error, /not found|not pinned/i)) throw error;
      log.debug({ description: (error as GrammyError).description }, "message already unpinned");
    }
    await store.record(post, { kind: "unpinned" }, clock.now());
    log.info({ messageCount: 1 }, "post unpinned");
    return { done: true } as const;
  }

  async function remove(api: Api, post: PostRow, channel: ChannelView, log: Logger) {
    try {
      if (post.messageIds.length > 1) {
        for (let i = 0; i < post.messageIds.length; i += DELETE_CHUNK) {
          await api.deleteMessages(
            channel.telegramChatId,
            post.messageIds.slice(i, i + DELETE_CHUNK),
          );
        }
      } else {
        await api.deleteMessage(channel.telegramChatId, post.messageIds[0] ?? 0);
      }
    } catch (error) {
      if (isRejected(error, /message to delete not found/i)) {
        const deletedExternal = await store.record(
          post,
          { kind: "deleted", source: "external" },
          clock.now(),
        );
        if (deletedExternal) await emitDeleted(deletedExternal);
        await removeJob(deps.queue, lifecycleJobId("unpin", post.id));
        log.info("post was already deleted in the channel");
        return { done: true } as const;
      }
      if (isRejected(error, /message can't be deleted/i)) return convertToReminder(post, log);
      throw error;
    }
    const deleted = await store.record(post, { kind: "deleted", source: "job" }, clock.now());
    if (deleted) await emitDeleted(deleted);
    await removeJob(deps.queue, lifecycleJobId("unpin", post.id));
    log.info({ messageCount: post.messageIds.length }, "post deleted");
    await deps.notifier.notifyEditor(post, channel, "posts-lifecycle-deleted", {
      postNo: post.number,
      channel: channel.title,
    });
    return { done: true } as const;
  }

  async function convertToReminder(post: PostRow, log: Logger): Promise<LifecycleJobResult> {
    await scheduleJob(
      deps.queue,
      "delete-reminder",
      { postId: post.id },
      { jobId: lifecycleJobId("delete-reminder", post.id), delayMs: 0 },
    );
    await store.event(post, "delete_converted_to_reminder");
    log.warn("delete window passed, reminder scheduled");
    return { done: true };
  }

  async function sendReminder(
    post: PostRow,
    channel: ChannelView,
    log: Logger,
  ): Promise<LifecycleJobResult> {
    const first = post.messageIds[0];
    const link = first === undefined ? null : messageLink(channel, first);
    const sent = await deps.notifier.notifyEditor(
      post,
      channel,
      "posts-lifecycle-delete-reminder",
      { postNo: post.number, channel: channel.title },
      {
        reply_markup: (t) => {
          const rows: InlineKeyboardButton[][] = [];
          if (link) rows.push([{ text: t("posts-lifecycle-open-post"), url: link }]);
          rows.push([
            {
              text: t("posts-lifecycle-deleted-manually"),
              callback_data: encodeCallbackData("pl", post.number, "done"),
            },
            {
              text: t("posts-lifecycle-remind-tomorrow"),
              callback_data: encodeCallbackData("pl", post.number, "later"),
            },
          ]);
          return { inline_keyboard: rows };
        },
      },
    );
    if (!sent) {
      log.warn("editor unreachable");
      return { skipped: "editor_unreachable" };
    }
    await store.record(post, { kind: "reminded" }, clock.now());
    log.info("delete reminder sent");
    return { done: true };
  }

  return {
    pin: handler("pin"),
    unpin: handler("unpin"),
    delete: handler("delete"),
    "delete-reminder": handler("delete-reminder"),
  };
}
