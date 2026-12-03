import type { Job, Queue } from "bullmq";

import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  jobIdFor,
  removeScheduler,
  scheduleJob,
  upsertScheduler,
  type SchedulerRepeat,
} from "../../../infrastructure/queue/index.js";
import {
  DomainError,
  err,
  MINUTE_MS,
  ok,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import {
  nextOccurrences,
  shouldRunAt,
  toSchedulerOptions,
  untilPassed,
  validateRepeatRule,
  type RepeatIssueCode,
  type RepeatRule,
} from "../models/repeat-rule.js";
import type { RepeatStore } from "../repositories/repeat-store.js";
import type { PostRow } from "../schema.js";
import { postErrors } from "./post-errors.js";
import type { ScheduleEvents } from "./schedule-events.js";
import { PUBLISH_JOB } from "./schedule-service.js";

export const REPEAT_RUN_JOB = "repeat-run";

export type RepeatStopReason =
  "limit_reached" | "until_passed" | "parent_cancelled" | "parent_deleted" | "cleared";

export type RepeatRunResult =
  | { readonly created: boolean; readonly childPostId: string }
  | { readonly skipped: "parent_inactive" | "not_due" | "limit_reached" | "until_passed" };

export interface RepeatPreview {
  readonly rule: RepeatRule;
  readonly timeZone: string;
  readonly next: readonly Date[];
}

export interface RepeatService {
  setRepeat(
    tenant: TenantContext,
    postNumber: number,
    rule: RepeatRule | null,
  ): Promise<Result<PostRow, RepeatIssueCode[] | DomainError>>;
  /** Creates or updates `repeat-<postId>` for a published parent. */
  syncScheduler(post: PostRow): Promise<void>;
  stopRepeat(postId: string, reason: RepeatStopReason): Promise<void>;
  /** The `repeat-run` job: one child post per scheduler slot. */
  runRepeat(job: Job): Promise<RepeatRunResult>;
  /** Rule, channel time zone and next runs for the menu. */
  preview(tenant: TenantContext, post: PostRow): Promise<RepeatPreview | null>;
  /** Channel time zone of a post (UTC when it has no channel). */
  timeZoneOf(tenant: TenantContext, post: PostRow): Promise<string>;
}

export interface RepeatServiceDeps {
  readonly store: RepeatStore;
  /** `post-lifecycle`: holds the `repeat-<postId>` schedulers. */
  readonly queue: Queue;
  readonly publishQueue: Queue;
  readonly channels: ChannelsApi;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Committed schedule changes; absent in isolated service unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

const notForChild = () => new DomainError("repeat_not_for_child", "posts-repeat-not-for-child");
const INACTIVE = new Set(["cancelled", "failed"]);
const REPEATABLE = new Set(["draft", "scheduled", "published"]);

export const repeatSchedulerId = (postId: string) => jobIdFor("repeat", postId);

export function createRepeatService(deps: RepeatServiceDeps): RepeatService {
  const { store, clock } = deps;
  const log = deps.logger.child({ component: "repeat" });

  async function timeZoneOf(tenant: TenantContext | { tenantId: string }, post: PostRow) {
    if (!post.channelId) return "UTC";
    const channel = await deps.channels.getChannel(tenant, post.channelId);
    return channel?.timezone ?? "UTC";
  }

  async function mayChange(tenant: TenantContext, post: PostRow): Promise<boolean> {
    if (tenant.role === "owner" || tenant.role === "admin") return true;
    if (!post.channelId) return post.editorTelegramUserId === tenant.actorTelegramId;
    if ((await deps.channels.requirePermission(tenant, post.channelId, "edit_any")).ok) return true;
    return (
      post.editorTelegramUserId === tenant.actorTelegramId &&
      (await deps.channels.requirePermission(tenant, post.channelId, "schedule")).ok
    );
  }

  async function stopRepeat(postId: string, reason: RepeatStopReason): Promise<void> {
    const removed = await removeScheduler(deps.queue, repeatSchedulerId(postId));
    log.info({ postId, reason, removed }, "repeat stopped");
  }

  async function syncScheduler(post: PostRow): Promise<void> {
    const rule = post.options.repeat;
    const anchor = post.publishedAt ?? post.publishAt;
    if (!rule || post.parentPostId !== null || post.status !== "published" || !anchor) return;
    const tz = await timeZoneOf({ tenantId: post.tenantId }, post);
    const options = toSchedulerOptions(rule, anchor, tz);
    const bounds = {
      startDate: options.startDate,
      ...(options.endDate ? { endDate: options.endDate } : {}),
    };
    const repeat: SchedulerRepeat =
      options.every !== undefined
        ? { everyMs: options.every, ...bounds }
        : { pattern: options.pattern ?? "", tz: options.tz ?? tz, ...bounds };
    await upsertScheduler(deps.queue, repeatSchedulerId(post.id), repeat, {
      name: REPEAT_RUN_JOB,
      data: { postId: post.id },
    });
    log.info(
      {
        tenantId: post.tenantId,
        postId: post.id,
        kind: rule.kind,
        every: options.every ?? null,
        pattern: options.pattern ?? null,
        tz,
      },
      "repeat scheduler upserted",
    );
  }

  return {
    syncScheduler,
    stopRepeat,
    timeZoneOf,

    async setRepeat(tenant, postNumber, rule) {
      const post = await store.findByNumber(tenant.tenantId, postNumber);
      if (!post) return err(postErrors.notFound());
      if (post.parentPostId !== null) return err(notForChild());
      if (!(await mayChange(tenant, post))) return err(postErrors.forbidden());
      if (!REPEATABLE.has(post.status)) return err(postErrors.wrongStatus({ status: post.status }));
      if (rule) {
        const issues = validateRepeatRule(rule, {
          now: clock.now(),
          timeZone: await timeZoneOf(tenant, post),
        });
        if (issues.length > 0) return err(issues);
      }
      const row = await store.saveOptions(
        post,
        { ...post.options, repeat: rule },
        tenant.actorTelegramId,
      );
      if (!row) return err(postErrors.notFound());
      log.info(
        { tenantId: tenant.tenantId, postId: post.id, kind: rule?.kind ?? null },
        "repeat rule saved",
      );
      if (!rule) {
        await stopRepeat(post.id, "cleared");
      } else if (row.status === "published") {
        try {
          await syncScheduler(row);
        } catch (error) {
          // The rule stays saved; the next sync repairs the scheduler.
          log.error({ err: error, postId: post.id }, "repeat scheduler upsert failed");
          return err(new DomainError("repeat_scheduler_failed", "common-error-generic"));
        }
      }
      return ok(row);
    },

    async runRepeat(job) {
      const { postId } = job.data as { postId: string };
      const runLog = childLogger(log, { jobId: job.id ?? "", postId });
      const parent = await store.loadPost(postId);
      const rule = parent?.options.repeat ?? null;
      if (!parent || !rule || INACTIVE.has(parent.status) || !parent.channelId) {
        await stopRepeat(postId, parent?.status === "cancelled" ? "parent_cancelled" : "cleared");
        return { skipped: "parent_inactive" };
      }
      const tenant = { tenantId: parent.tenantId };
      const tz = await timeZoneOf(tenant, parent);
      const anchor = parent.publishedAt ?? parent.publishAt ?? clock.now();
      // Stable across retries: the time BullMQ planned this run for.
      const planned = job.timestamp + (job.opts.delay ?? 0);
      const slot = new Date(Math.floor(planned / MINUTE_MS) * MINUTE_MS);
      if (!shouldRunAt(rule, slot, anchor, tz)) {
        runLog.debug({ reason: "not_due", slot }, "repeat run skipped");
        return { skipped: "not_due" };
      }
      if (untilPassed(rule, clock.now(), tz)) {
        await stopRepeat(postId, "until_passed");
        return { skipped: "until_passed" };
      }
      const made = await store.countChildren(parent.id);
      if (rule.maxCount !== undefined && made >= rule.maxCount) {
        await stopRepeat(postId, "limit_reached");
        return { skipped: "limit_reached" };
      }

      const { child, created } = await store.createChild(parent, slot, clock.now());
      if (!created) runLog.debug({ reason: "conflict_existing_child" }, "repeat run skipped");
      if (created && child.channelId && deps.scheduleEvents) {
        await deps.scheduleEvents.emit({
          tenantId: child.tenantId,
          channelId: child.channelId,
          postId: child.id,
          reason: "repeat",
        });
      }
      // Rethrows on failure so BullMQ retries; the unique slot prevents a second child.
      await scheduleJob(
        deps.publishQueue,
        PUBLISH_JOB,
        { postId: child.id },
        { jobId: jobIdFor("publish", child.id), delayMs: 0 },
      );
      if (created) {
        runLog.info(
          { tenantId: parent.tenantId, childPostId: child.id, slot },
          "repeat child created",
        );
        if (rule.maxCount !== undefined && made + 1 >= rule.maxCount) {
          await stopRepeat(postId, "limit_reached");
        }
      }
      return { created, childPostId: child.id };
    },

    async preview(tenant, post) {
      const rule = post.options.repeat;
      if (!rule) return null;
      const timeZone = await timeZoneOf(tenant, post);
      const anchor = post.publishedAt ?? post.publishAt ?? clock.now();
      return { rule, timeZone, next: nextOccurrences(rule, anchor, timeZone, 3, clock.now()) };
    },
  };
}
