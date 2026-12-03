import type { Job, Queue } from "bullmq";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DAY_MS,
  err,
  ok,
  DomainError,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import { lifecycleJobId, LIFECYCLE_JOBS, type LifecycleJobName } from "../jobs/lifecycle-jobs.js";
import {
  delayFor,
  planLifecycle,
  validateLifecycleOptions,
  type LifecycleIssue,
  type LifecyclePlan,
  type LifecycleWarning,
} from "../models/post-lifecycle.js";
import type { PostOptions } from "../models/post-options.js";
import type { LifecycleStore } from "../repositories/lifecycle-store.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository } from "../repositories/post-repository.js";
import type { PostRow } from "../schema.js";
import type { PostFollowUps } from "./follow-ups.js";
import { postErrors } from "./post-errors.js";
import type { ScheduleEvents } from "./schedule-events.js";

export type LifecyclePatch = Pick<PostOptions, "pin" | "unpinAfterMinutes" | "deleteAfterMinutes">;

/** Options an editor changes from the settings menu or a batch edit. */
export type PostOptionsPatch = Partial<
  Pick<
    PostOptions,
    | "pin"
    | "unpinAfterMinutes"
    | "deleteAfterMinutes"
    | "silent"
    | "protect"
    | "topicThreadId"
    | "templateEnabled"
  >
>;

/** Send options only matter before publishing. */
const SEND_OPTION_KEYS = ["silent", "protect", "topicThreadId", "templateEnabled"] as const;
const SEND_OPTIONS_EDITABLE = new Set(["draft", "scheduled", "failed", "cancelled"]);

export interface LifecycleUpdate {
  readonly post: PostRow;
  readonly plan: LifecyclePlan | null;
  readonly warnings: readonly LifecycleWarning[];
}

export interface LifecycleService extends PostFollowUps {
  /** Schedules the planned follow-ups of a published post whose state is still open. */
  scheduleFollowUps(post: PostRow): Promise<LifecyclePlan | null>;
  /** Removes waiting and delayed follow-ups; an active one is left to finish. */
  cancelFollowUps(postId: string): Promise<void>;
  /** Re-plans the follow-ups of a published post after an option change. */
  syncFollowUps(post: PostRow): Promise<void>;
  updateLifecycleOptions(
    tenant: TenantContext,
    postId: string,
    patch: LifecyclePatch,
  ): Promise<Result<LifecycleUpdate, LifecycleIssue[] | DomainError>>;
  /** Lifecycle and send options; send options are locked once the post is out. */
  updatePostOptions(
    tenant: TenantContext,
    postId: string,
    patch: PostOptionsPatch,
  ): Promise<Result<LifecycleUpdate, LifecycleIssue[] | DomainError>>;
  /** "Deleted manually" on a reminder. */
  markManuallyDeleted(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<PostRow, DomainError>>;
  /** "Remind tomorrow" on a reminder. */
  remindLater(tenant: TenantContext, postNumber: number): Promise<Result<PostRow, DomainError>>;
}

export interface LifecycleServiceDeps {
  readonly db: Database;
  readonly store: LifecycleStore;
  /** The `post-lifecycle` queue. */
  readonly queue: Queue;
  readonly channels: ChannelsApi;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Keeps `repeat-<postId>` in step with the post (Task 27). */
  readonly repeat?: { syncScheduler(post: PostRow): Promise<void> };
  /** Committed schedule changes; absent in isolated service unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

const PENDING = new Set(["waiting", "delayed", "prioritized", "paused"]);

export function createLifecycleService(deps: LifecycleServiceDeps): LifecycleService {
  const { db, queue, clock } = deps;
  const log = deps.logger.child({ component: "lifecycle" });

  async function add(name: LifecycleJobName, postId: string, delayMs: number): Promise<void> {
    await scheduleJob(queue, name, { postId }, { jobId: lifecycleJobId(name, postId), delayMs });
  }

  async function scheduleFollowUps(post: PostRow): Promise<LifecyclePlan | null> {
    if (post.status !== "published" || !post.publishedAt) return null;
    if (post.options.repeat && post.parentPostId === null && deps.repeat) {
      await deps.repeat.syncScheduler(post);
    }
    const now = clock.now();
    const planned = planLifecycle(post.publishedAt, post.options, now);
    if (!planned.ok) {
      log.warn(
        { postId: post.id, issues: planned.error.map((i) => i.code) },
        "lifecycle not planned",
      );
      return null;
    }
    const plan = planned.value;
    if (plan.pinAt && post.pinnedAt === null) await add("pin", post.id, delayFor(plan.pinAt, now));
    if (plan.unpinAt && post.unpinnedAt === null) {
      await add("unpin", post.id, delayFor(plan.unpinAt, now));
    }
    if (plan.deleteAt && post.deletedAt === null) {
      await add("delete", post.id, delayFor(plan.deleteAt, now));
    }
    if (plan.deleteReminderAt && post.deleteRemindedAt === null) {
      await add("delete-reminder", post.id, delayFor(plan.deleteReminderAt, now));
    }
    log.debug(
      {
        postId: post.id,
        hasPin: plan.pinAt !== undefined,
        hasUnpin: plan.unpinAt !== undefined,
        hasDelete: plan.deleteAt !== undefined,
        hasReminder: plan.deleteReminderAt !== undefined,
        warnings: plan.warnings,
      },
      "lifecycle planned",
    );
    return plan;
  }

  async function cancelFollowUps(postId: string): Promise<void> {
    for (const name of LIFECYCLE_JOBS) {
      const job = (await queue.getJob(lifecycleJobId(name, postId))) as Job | undefined;
      if (!job) continue;
      const state = await job.getState();
      if (PENDING.has(state)) {
        await job.remove();
      } else if (state === "active") {
        log.debug({ postId, name }, "follow-up job active, left in place");
      }
    }
  }

  async function syncFollowUps(post: PostRow): Promise<void> {
    await cancelFollowUps(post.id);
    if (post.status !== "published") return;
    // Pin turned off on a pinned post: unpin now.
    if (post.options.pin !== true && post.pinnedAt !== null && post.unpinnedAt === null) {
      await add("unpin", post.id, 0);
    }
    await scheduleFollowUps(post);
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

  async function updatePostOptions(
    tenant: TenantContext,
    postId: string,
    patch: PostOptionsPatch,
  ): Promise<Result<LifecycleUpdate, LifecycleIssue[] | DomainError>> {
    const post = await postRepository.findPostById(db, tenant.tenantId, postId);
    if (!post) return err(postErrors.notFound());
    if (!(await mayChange(tenant, post))) return err(postErrors.forbidden());
    if (post.status === "deleted") return err(postErrors.wrongStatus({ status: post.status }));
    if (SEND_OPTION_KEYS.some((key) => key in patch) && !SEND_OPTIONS_EDITABLE.has(post.status)) {
      return err(new DomainError("options_published_locked", "posts-options-published-locked"));
    }

    const options: PostOptions = { ...post.options, ...patch };
    // Turning pin off also drops a pending unpin.
    if (options.pin !== true) options.unpinAfterMinutes = null;
    const issues = validateLifecycleOptions(options);
    if (issues.length > 0) return err(issues);

    const keys = Object.keys(patch).join(",");
    const row = await db.transaction(async (tx) => {
      const updated = await postRepository.updatePost(tx, tenant.tenantId, postId, { options });
      await postEventRepository.insertEvent(tx, {
        postId,
        tenantId: tenant.tenantId,
        type: "options_changed",
        actor: tenant.actorTelegramId,
        details: { keys },
      });
      return updated;
    });
    if (!row) return err(postErrors.notFound());
    log.info({ tenantId: tenant.tenantId, postId, keys }, "lifecycle options changed");

    if (row.status === "published") await syncFollowUps(row);
    const base = row.publishedAt ?? row.publishAt ?? clock.now();
    const planned = planLifecycle(base, row.options, clock.now());
    const plan = planned.ok ? planned.value : null;
    return ok({ post: row, plan, warnings: plan?.warnings ?? [] });
  }

  async function findForReminder(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<PostRow, DomainError>> {
    const post = await postRepository.findPostByNumber(db, tenant.tenantId, postNumber);
    if (!post || !post.channelId) return err(postErrors.notFound());
    const permitted = await deps.channels.requirePermission(tenant, post.channelId, "delete");
    if (!permitted.ok) return err(postErrors.forbidden());
    return ok(post);
  }

  return {
    scheduleFollowUps,
    cancelFollowUps,
    syncFollowUps,

    async afterPublish(post) {
      await scheduleFollowUps(post);
    },

    async afterUnschedule(post) {
      await cancelFollowUps(post.id);
    },

    updateLifecycleOptions: (tenant, postId, patch) => updatePostOptions(tenant, postId, patch),
    updatePostOptions: (tenant, postId, patch) => updatePostOptions(tenant, postId, patch),

    async markManuallyDeleted(tenant, postNumber) {
      const found = await findForReminder(tenant, postNumber);
      if (!found.ok) return found;
      const row = await deps.store.record(
        found.value,
        { kind: "deleted", source: "manual" },
        clock.now(),
        tenant.actorTelegramId,
      );
      const deleted = row ?? found.value;
      if (deleted.channelId && deps.scheduleEvents) {
        await deps.scheduleEvents.emit({
          tenantId: deleted.tenantId,
          channelId: deleted.channelId,
          postId: deleted.id,
          reason: "deleted",
        });
      }
      await cancelFollowUps(found.value.id);
      log.info({ tenantId: tenant.tenantId, postId: found.value.id }, "post marked deleted");
      return ok(row ?? found.value);
    },

    async remindLater(tenant, postNumber) {
      const found = await findForReminder(tenant, postNumber);
      if (!found.ok) return found;
      await add("delete-reminder", found.value.id, DAY_MS);
      log.info({ tenantId: tenant.tenantId, postId: found.value.id }, "delete reminder postponed");
      return ok(found.value);
    },
  };
}
