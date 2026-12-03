import { DelayedError, type Job } from "bullmq";
import { GrammyError, HttpError } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { Database, Transaction } from "../../../infrastructure/db/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  deferJob,
  type BotRateLimiter,
  type JobRegistration,
  type RateLimitChatType,
} from "../../../infrastructure/queue/index.js";
import {
  BotUnavailableError,
  describeTelegramError,
} from "../../../infrastructure/telegram/index.js";
import { MINUTE_MS, encodeCallbackData, type Clock } from "../../../shared/index.js";
import type {
  BotApiProvider,
  ChannelKind,
  ChannelsApi,
  ChannelView,
} from "../../channels/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import { hasBlockingIssues, toSendPlan, validate } from "../models/post-content.js";
import { canTransition, type PostEventType, type PostStatus } from "../models/post-status.js";
import { classifyTelegramError, type TelegramFailureInput } from "../models/telegram-error.js";
import { noteRepository } from "../repositories/note-repository.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository, type PostPatch } from "../repositories/post-repository.js";
import type { PostEventDetails, PostRow } from "../schema.js";
import type { PostFollowUps } from "../services/follow-ups.js";
import type { PublishHooks, PostView } from "../services/publish-hooks.js";
import {
  identityRenderHooks,
  renderInputFor,
  type RenderHooksRef,
} from "../services/render-hooks.js";
import { messageLink, type PostNotifier } from "../services/post-notifier.js";
import { PUBLISH_JOB, type PublishJobData } from "../services/schedule-service.js";
import type { ScheduleChangedEvent, ScheduleEvents } from "../services/schedule-events.js";
import { SendPlanError, executeSendPlan } from "../services/telegram-sender.js";

export interface PublishResult {
  readonly status:
    "published" | "already_published" | "unknown" | "skipped" | "early" | "missing" | "failed";
  readonly messageCount?: number;
  readonly code?: string;
}

export interface PublishJobDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  readonly notifier: PostNotifier;
  readonly followUps: PostFollowUps;
  readonly logger: Logger;
  readonly clock: Clock;
  /** Template rendering (Task 31); identity when absent. */
  readonly hooks?: RenderHooksRef;
  /** Publish gates, content transformers and menu contributions (Task 36). */
  readonly publishHooks?: PublishHooks;
  /** System access to the post view before the locking transaction. */
  readonly loadPostView?: (postId: string) => Promise<PostView | null>;
  /** Committed schedule changes; absent in isolated job unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

/** A job that finds `publish_at` this far ahead lost a race with a reschedule. */
const EARLY_TOLERANCE_MS = 5_000;
const RIGHTS_MAX_AGE_MS = 10 * MINUTE_MS;
const REFRESH_RIGHTS_ON = new Set(["bot_forbidden", "rights_missing", "chat_not_found"]);
const RIGHTS_ERROR_CODES: Readonly<Record<string, string>> = {
  channel_rights_missing: "rights_missing",
  channel_inactive: "channel_inactive",
  channel_not_found: "channel_not_found",
};

function rateLimitChatType(kind: ChannelKind): RateLimitChatType {
  if (kind === "channel") return "channel";
  return kind === "group" ? "group" : "supergroup";
}

function failureInput(error: unknown): TelegramFailureInput | null {
  if (error instanceof GrammyError) {
    return { kind: "api", errorCode: error.error_code, description: error.description };
  }
  if (error instanceof HttpError) return { kind: "network" };
  return null;
}

const unknownButtons =
  (postNumber: number) =>
  (t: (key: string) => string): InlineKeyboardMarkup => ({
    inline_keyboard: [
      [
        {
          text: t("posts-btn-mark-published"),
          callback_data: encodeCallbackData("p", postNumber, "ok"),
        },
        {
          text: t("posts-btn-publish-again"),
          callback_data: encodeCallbackData("p", postNumber, "re"),
        },
      ],
    ],
  });

/** Replaces URL buttons row-major, wherever callback rows sit between them. */
function replaceKeyboardUrls(
  keyboard: readonly (readonly InlineKeyboardButton[])[],
  buttons: PostContentJson["buttons"],
): InlineKeyboardButton[][] {
  const replacements = buttons.flat();
  const urlCount = keyboard
    .flat()
    .filter((button) => "url" in button && typeof button.url === "string").length;
  if (urlCount !== replacements.length) return keyboard.map((row) => [...row]);
  let next = 0;
  return keyboard.map((row) =>
    row.map((button) => {
      if (!("url" in button) || typeof button.url !== "string") return { ...button };
      const replacement = replacements[next];
      next += 1;
      return replacement ? { ...button, url: replacement.url } : { ...button };
    }),
  );
}

/**
 * `publish/publish`: sends a scheduled post exactly once. `message_ids` and
 * `published` are written in one transaction; a job that finds `publishing`
 * (a crash mid-send) marks the post `unknown` and never sends again.
 */
export function createPublishProcessor(deps: PublishJobDeps) {
  const { db, channels, clock } = deps;
  const hooks = () => deps.hooks?.current ?? identityRenderHooks;

  async function emitChanged(row: PostRow, reason: ScheduleChangedEvent["reason"]): Promise<void> {
    if (!row.channelId || !deps.scheduleEvents) return;
    await deps.scheduleEvents.emit({
      tenantId: row.tenantId,
      channelId: row.channelId,
      postId: row.id,
      reason,
    });
  }

  /** Moves a locked post to `to` when the transition is allowed; returns the new row. */
  async function transition(
    tx: Transaction,
    post: PostRow,
    to: PostStatus,
    patch: Partial<PostPatch>,
    event: { type: PostEventType; details?: PostEventDetails } | null,
  ): Promise<PostRow | null> {
    if (!canTransition(post.status, to)) return null;
    const row = await postRepository.updatePost(tx, post.tenantId, post.id, {
      ...patch,
      status: to,
    });
    if (event) {
      await postEventRepository.insertEvent(tx, {
        postId: post.id,
        tenantId: post.tenantId,
        type: event.type,
        actor: null,
        ...(event.details ? { details: event.details } : {}),
      });
    }
    return row;
  }

  /** Locks the post and applies the change if its status still allows it. */
  async function update(
    postId: string,
    to: PostStatus,
    patch: Partial<PostPatch>,
    event: { type: PostEventType; details?: PostEventDetails } | null,
  ): Promise<PostRow | null> {
    return db.transaction(async (tx) => {
      const locked = await postRepository.findPostByIdForUpdate(tx, postId);
      return locked ? transition(tx, locked, to, patch, event) : null;
    });
  }

  return async function processPublish(
    job: Job<PublishJobData>,
    token: string | undefined,
  ): Promise<PublishResult> {
    const postId = job.data.postId;
    let log = childLogger(deps.logger, { postId, jobId: job.id ?? "" });
    const started = clock.nowMs();

    async function fail(
      post: PostRow,
      channel: ChannelView | null,
      code: string,
      options: {
        notify?: boolean;
        messageIds?: number[];
        messageKey?: string;
        messageParams?: Readonly<Record<string, string | number | boolean>>;
        eventType?: PostEventType;
        eventDetails?: PostEventDetails;
      } = {},
    ): Promise<PublishResult> {
      const failedRow = await update(
        post.id,
        "failed",
        {
          lastErrorCode: code,
          lastErrorAt: clock.now(),
          ...(options.messageIds ? { messageIds: options.messageIds } : {}),
        },
        {
          type: options.eventType ?? "failed",
          details: { code, ...(options.eventDetails ?? {}) },
        },
      );
      if (failedRow) await emitChanged(failedRow, "failed");
      log.warn({ code }, "post publish failed");
      if (channel && options.notify !== false) {
        const customParams = Object.fromEntries(
          Object.entries(options.messageParams ?? {}).map(([key, value]) => [
            key,
            typeof value === "boolean" ? String(value) : value,
          ]),
        );
        await deps.notifier.notifyEditor(
          post,
          channel,
          options.messageKey ?? "posts-failed",
          {
            number: post.number,
            postNo: post.number,
            channel: channel.title,
            ...customParams,
          },
          options.messageKey ? {} : { keyParams: { reason: `posts-fail-${code}` } },
        );
      }
      return { status: "failed", code };
    }

    async function markUnknown(
      post: PostRow,
      channel: ChannelView | null,
      code: string,
    ): Promise<PublishResult> {
      const unknownRow = await update(
        post.id,
        "unknown",
        { lastErrorCode: code, lastErrorAt: clock.now() },
        { type: "unknown", details: { code } },
      );
      if (unknownRow) await emitChanged(unknownRow, "failed");
      log.warn({ code }, "post state unknown");
      if (channel) {
        await deps.notifier.notifyEditor(
          post,
          channel,
          "posts-unknown",
          { number: post.number, channel: channel.title },
          { reply_markup: unknownButtons(post.number) },
        );
      }
      return { status: "unknown", code };
    }

    try {
      // Publish gates run before the row is locked; a waiting gate defers without an attempt.
      const gateView = deps.loadPostView ? await deps.loadPostView(postId) : null;
      if (gateView?.status === "scheduled" && deps.publishHooks) {
        const gate = await deps.publishHooks.runGates({ post: gateView, phase: "publish" });
        log.debug({ state: gate.state, phase: "publish" }, "publish gate result");
        if (gate.state === "blocked") {
          const post = await postRepository.findPostByIdForJob(db, postId);
          if (!post) return { status: "missing" };
          const channel = post.channelId
            ? await channels.getChannel({ tenantId: post.tenantId }, post.channelId)
            : null;
          return fail(post, channel, gate.code, {
            messageKey: gate.messageKey,
            messageParams: gate.params ?? {},
            eventType: "gate_blocked",
          });
        }
        if (gate.state === "wait") {
          const gateWaits = job.data.gateWaits ?? 0;
          if (gateWaits >= 10) {
            const post = await postRepository.findPostByIdForJob(db, postId);
            if (!post) return { status: "missing" };
            const channel = post.channelId
              ? await channels.getChannel({ tenantId: post.tenantId }, post.channelId)
              : null;
            return fail(post, channel, "publish_gate_timeout", {
              messageKey: "posts-publish-gate-timeout",
            });
          }
          const nextWaits = gateWaits + 1;
          await job.updateData({ ...job.data, gateWaits: nextWaits });
          log.warn(
            { gateWaits: nextWaits, reasonCode: gate.reasonCode },
            "publish deferred by gate",
          );
          return await deferJob(job, token, 60_000);
        }
      }

      // Tx 1: decide whether this job should send at all.
      const first = await db.transaction(async (tx) => {
        const post = await postRepository.findPostByIdForUpdate(tx, postId);
        if (!post) return { kind: "missing" as const };
        if (post.status === "published") return { kind: "already" as const };
        if (post.status === "publishing") {
          const row = await transition(
            tx,
            post,
            "unknown",
            { lastErrorCode: "interrupted", lastErrorAt: clock.now() },
            { type: "unknown", details: { code: "interrupted" } },
          );
          return { kind: "interrupted" as const, post: row ?? post, changed: row !== null };
        }
        if (post.status !== "scheduled") return { kind: "skipped" as const, status: post.status };
        if (post.publishAt && post.publishAt.getTime() > clock.nowMs() + EARLY_TOLERANCE_MS) {
          return { kind: "early" as const };
        }
        const note = post.noteId
          ? await noteRepository.findNoteById(tx, post.tenantId, post.noteId)
          : null;
        return { kind: "ready" as const, post, content: note?.content ?? null };
      });

      switch (first.kind) {
        case "missing":
          log.warn("publish job for missing post");
          return { status: "missing" };
        case "already":
          log.info("post already published");
          return { status: "already_published" };
        case "skipped":
          log.info({ status: first.status }, "stale publish job skipped");
          return { status: "skipped" };
        case "early":
          log.warn("publish job ran early: post was rescheduled");
          return { status: "early" };
        case "interrupted": {
          if (first.changed) await emitChanged(first.post, "failed");
          const channel = first.post.channelId
            ? await channels.getChannel({ tenantId: first.post.tenantId }, first.post.channelId)
            : null;
          log = childLogger(log, { tenantId: first.post.tenantId });
          log.warn({ code: "interrupted" }, "post state unknown");
          if (channel) {
            await deps.notifier.notifyEditor(
              first.post,
              channel,
              "posts-unknown",
              { number: first.post.number, channel: channel.title },
              { reply_markup: unknownButtons(first.post.number) },
            );
          }
          return { status: "unknown", code: "interrupted" };
        }
        case "ready":
          break;
      }

      const { post } = first;
      const tenant = { tenantId: post.tenantId };
      log = childLogger(log, { tenantId: post.tenantId, channelId: post.channelId });
      if (!post.channelId) return fail(post, null, "channel_not_found");

      // Rights (cached up to 10 minutes) and content, before anything is sent.
      const rights = await channels.requireRights(tenant, post.channelId, ["publish"], {
        maxAgeMs: RIGHTS_MAX_AGE_MS,
      });
      if (!rights.ok) {
        const channel = await channels.getChannel(tenant, post.channelId);
        return fail(post, channel, RIGHTS_ERROR_CODES[rights.error.code] ?? "rights_missing");
      }
      const channel = rights.value;
      log = childLogger(log, { botId: channel.botId });
      const content: PostContentJson | null = first.content;
      if (
        !content ||
        hasBlockingIssues(validate(content, { longFormat: post.options.longFormat ?? "none" }))
      ) {
        return fail(post, channel, "content_invalid");
      }
      const rendered = await hooks().render(
        renderInputFor(post, channel.botId, content, "publish"),
      );
      if (!rendered.ok) {
        log.warn(
          { issues: rendered.error.map((issue) => issue.code) },
          "post render failed before publishing",
        );
        return fail(post, channel, "render_failed");
      }

      let contentToSend = rendered.value.content;
      let keyboardToSend = rendered.value.keyboard;
      if (gateView && deps.publishHooks) {
        contentToSend = await deps.publishHooks.applyContentTransformers({
          post: gateView,
          content: contentToSend,
        });
        if (
          hasBlockingIssues(
            validate(contentToSend, { longFormat: post.options.longFormat ?? "none" }),
          )
        ) {
          return fail(post, channel, "content_invalid_after_hooks", {
            messageKey: "posts-publish-content-invalid",
          });
        }
        // Content transformers may rewrite url buttons (click tracking). Callback
        // rows can sit between url rows, so replace urls by their row-major position
        // rather than assuming they form a prefix of the keyboard.
        if (contentToSend.buttons !== rendered.value.content.buttons) {
          keyboardToSend = replaceKeyboardUrls(keyboardToSend, contentToSend.buttons);
        }
      }

      const decision = await deps.rateLimiter.acquire(
        channel.botId,
        channel.telegramChatId,
        rateLimitChatType(channel.kind),
      );
      if (!decision.ok) {
        log.info({ waitMs: decision.waitMs }, "publish deferred by rate limiter");
        return await deferJob(job, token, decision.waitMs);
      }

      // Tx 2: claim the post. From here a crash leaves `publishing` → `unknown`.
      const claimed = await update(postId, "publishing", {}, { type: "publish_started" });
      if (!claimed || claimed.status !== "publishing") {
        log.info("post changed before publishing; skipped");
        return { status: "skipped" };
      }
      log.info("publish started");
      await emitChanged(claimed, "publishing");

      let handle;
      try {
        handle = await deps.getBotApi(channel.botId);
      } catch (error) {
        if (!(error instanceof BotUnavailableError)) throw error;
        log.info({ code: "bot_unavailable" }, "post publish failed: bot unavailable");
        await fail(claimed, channel, "bot_unavailable", { notify: false });
        throw error;
      }
      if (!handle) {
        log.error({ code: "bot_unavailable" }, "post publish failed: bot unavailable");
        return fail(claimed, channel, "bot_unavailable", { notify: false });
      }

      let messageIds: number[];
      try {
        messageIds = await executeSendPlan(
          handle.api,
          channel.telegramChatId,
          toSendPlan(contentToSend, post.options, {
            inlineKeyboard: keyboardToSend,
          }),
        );
      } catch (error) {
        const sent = error instanceof SendPlanError ? error.sentMessageIds : [];
        const cause = error instanceof SendPlanError ? error.cause : error;
        if (sent.length > 0) {
          return fail(claimed, channel, "partial_publish", { messageIds: sent });
        }
        const input = failureInput(cause);
        if (!input) {
          log.error({ err: cause }, "publish job crashed");
          return markUnknown(claimed, channel, "interrupted");
        }
        const failure = classifyTelegramError(input);
        log.warn({ ...describeTelegramError(cause), code: failure.code }, "telegram send failed");
        if (failure.action === "unknown") return markUnknown(claimed, channel, failure.code);
        if (failure.action === "fail") {
          const threadId = post.options.topicThreadId;
          if (failure.code === "topic_unavailable" && typeof threadId === "number") {
            // The topic was deleted in the group: forget it and tell the editor to pick another.
            log.warn({ threadId }, "topic not found on publish");
            await channels
              .removeTopic(tenant, channel.id, threadId)
              .catch((error: unknown) => log.warn({ err: error }, "topic not removed"));
            const result = await fail(claimed, channel, failure.code, { notify: false });
            await deps.notifier.notifyEditor(post, channel, "posts-topic-not-found", {
              postNo: post.number,
            });
            return result;
          }
          const result = await fail(claimed, channel, failure.code);
          if (REFRESH_RIGHTS_ON.has(failure.code)) {
            await channels.refreshRights(channel.id, post.tenantId).catch(() => null);
          }
          return result;
        }
        const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        if (lastAttempt) return fail(claimed, channel, failure.code);
        const retryRow = await update(
          postId,
          "scheduled",
          { lastErrorCode: failure.code, lastErrorAt: clock.now() },
          null,
        );
        if (retryRow) await emitChanged(retryRow, "scheduled");
        throw cause;
      }

      // Tx 3: ids and `published` together, so a retry never sends again.
      const published = await update(
        postId,
        "published",
        {
          publishedAt: clock.now(),
          messageIds,
          lastErrorCode: null,
          lastErrorAt: null,
        },
        { type: "published", details: { messageCount: messageIds.length } },
      );
      log.info(
        { messageCount: messageIds.length, durationMs: clock.nowMs() - started },
        "post published",
      );
      const row = published ?? claimed;
      if (published) await emitChanged(published, "published");
      if (deps.publishHooks) {
        for (const listener of deps.publishHooks.publishedListeners()) {
          try {
            await listener({
              tenantId: row.tenantId,
              botId: channel.botId,
              postId: row.id,
              postNumber: row.number,
              channelId: channel.id,
              kind: row.kind === "ad" ? "ad" : "regular",
              publishedAt: row.publishedAt ?? clock.now(),
              messageIds,
            });
          } catch (error) {
            log.warn(
              { err: error, listener: listener.name || "anonymous", postId: row.id },
              "published listener failed",
            );
          }
        }
      }
      try {
        await hooks().afterPublish({
          tenantId: row.tenantId,
          botId: channel.botId,
          channelId: channel.id,
          postId: row.id,
          postNumber: row.number,
          kind: row.kind,
          chatId: channel.telegramChatId,
          messageIds,
          urlButtons: contentToSend.buttons,
        });
      } catch (error) {
        // Comments button or reaction counters missing; the post itself is out.
        log.error({ err: error }, "after-publish hook failed");
      }
      try {
        await deps.followUps.afterPublish(row);
      } catch (error) {
        // The post is already out; a missing pin or delete must not fail the publish.
        log.error({ err: error }, "follow-ups scheduling failed");
        await postEventRepository
          .insertEvent(db, {
            postId,
            tenantId: row.tenantId,
            type: "lifecycle_failed",
            actor: null,
            details: { step: "schedule" },
          })
          .catch((eventError: unknown) =>
            log.error({ err: eventError }, "lifecycle_failed event not written"),
          );
      }
      const first0 = messageIds[0];
      const link = first0 === undefined ? null : messageLink(channel, first0);
      await deps.notifier.notifyEditor(
        row,
        channel,
        "posts-published",
        { number: row.number, channel: channel.title },
        link
          ? {
              reply_markup: (t) => ({
                inline_keyboard: [[{ text: t("posts-btn-open"), url: link }]],
              }),
            }
          : {},
      );
      return { status: "published", messageCount: messageIds.length };
    } catch (error) {
      if (error instanceof DelayedError) throw error;
      if (!(error instanceof GrammyError) && !(error instanceof HttpError)) {
        log.error({ err: error }, "publish job crashed");
      }
      throw error;
    }
  };
}

export function publishJobRegistration(deps: PublishJobDeps): JobRegistration {
  const processor = createPublishProcessor(deps);
  return {
    queue: "publish",
    name: PUBLISH_JOB,
    handle: (job, token) => processor(job as Job<PublishJobData>, token),
  };
}
