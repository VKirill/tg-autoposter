import type { Queue } from "bullmq";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DAY_MS,
  DomainError,
  err,
  ok,
  tenantLogContext,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, ChannelView, Permission } from "../../channels/index.js";
import { hasBlockingIssues, validate } from "../models/post-content.js";
import { canTransition, type PostStatus } from "../models/post-status.js";
import { findNextFreeSlot } from "../models/slot-search.js";
import { noteRepository } from "../repositories/note-repository.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository } from "../repositories/post-repository.js";
import { slotRepository } from "../repositories/slot-repository.js";
import type { PostRow } from "../schema.js";
import type { PostFollowUps } from "./follow-ups.js";
import { postViewOf, type PublishHooks } from "./publish-hooks.js";
import { mergeDefaults } from "../models/post-options.js";
import { identityRenderHooks, renderInputFor, type RenderHooksRef } from "./render-hooks.js";
import { postErrors, scheduleErrors } from "./post-errors.js";
import type { ScheduleEvents, ScheduleChangedEvent } from "./schedule-events.js";

export const PUBLISH_JOB = "publish";

export interface PublishJobData {
  readonly postId: string;
  readonly gateWaits?: number;
}

/** Earliest allowed `scheduleAt` time and the farthest one. */
const MIN_LEAD_MS = 30_000;
const MAX_AHEAD_MS = 365 * DAY_MS;
const SLOT_HORIZON_DAYS = 28;
const SLOT_LEAD_MS = 60_000;
const CHANNEL_SETTABLE: readonly PostStatus[] = ["draft", "scheduled", "failed", "cancelled"];

export interface ScheduleServiceDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly publishQueue: Queue;
  readonly followUps: PostFollowUps;
  readonly canEdit: (tenant: TenantContext, post: PostRow) => Promise<boolean>;
  readonly logger: Logger;
  readonly clock: Clock;
  /** Template rendering and channel defaults (Task 31); identity when absent. */
  readonly hooks?: RenderHooksRef;
  /** Publish gates of other modules (Task 36); empty when absent. */
  readonly publishHooks?: Pick<PublishHooks, "runGates">;
  /** Stops a recurring series when its parent is cancelled (Task 27). */
  readonly repeat?: { stopRepeat(postId: string, reason: "parent_cancelled"): Promise<void> };
  /** Committed schedule changes; absent in isolated service unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

type PostResult = Promise<Result<PostRow, DomainError>>;

export interface ScheduleService {
  chooseChannel(tenant: TenantContext, postId: string, channelNo: number): PostResult;
  scheduleAt(tenant: TenantContext, postId: string, at: Date): PostResult;
  publishNow(tenant: TenantContext, postId: string): PostResult;
  scheduleNextSlot(tenant: TenantContext, postId: string): PostResult;
  cancel(tenant: TenantContext, postId: string): PostResult;
  /** The editor confirms that a post of unknown state did go out. */
  markPublished(tenant: TenantContext, postId: string): PostResult;
}

const channelNotFound = () => new DomainError("channel_not_found", "channels-error-not-found");

/** Channel choice, scheduling, publish-now, next free slot and cancel. */
export function createScheduleService(deps: ScheduleServiceDeps): ScheduleService {
  const { db, channels, clock } = deps;
  const log = deps.logger.child({ component: "schedule" });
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

  /** Who may schedule this post into its channel, and is the content publishable. */
  async function assertCanSchedule(
    tenant: TenantContext,
    post: PostRow,
    permission: Extract<Permission, "schedule" | "publish_now">,
  ): Promise<Result<ChannelView, DomainError>> {
    if (!post.channelId) return err(scheduleErrors.channelMissing());
    const note = post.noteId
      ? await noteRepository.findNoteById(db, tenant.tenantId, post.noteId)
      : null;
    if (
      !note ||
      hasBlockingIssues(validate(note.content, { longFormat: post.options.longFormat ?? "none" }))
    ) {
      return err(postErrors.contentInvalid());
    }
    const role = await channels.requirePermission(tenant, post.channelId, permission);
    if (!role.ok) return role;
    if (role.value === "author" && post.editorTelegramUserId !== tenant.actorTelegramId) {
      return err(postErrors.forbidden());
    }
    const channel = await channels.requireRights(tenant, post.channelId, ["publish"]);
    if (!channel.ok) return channel;
    // The template may push the content over a limit (e.g. caption + signature).
    const rendered = await hooks().render(
      renderInputFor(post, channel.value.botId, note.content, "publish"),
    );
    if (!rendered.ok) {
      const issue = rendered.error.find((item) => item.severity === "error");
      return err(issue ? postErrors.renderIssue(issue) : postErrors.contentInvalid());
    }
    if (post.status === "publishing") return err(scheduleErrors.inProgress());
    if (!canTransition(post.status, "scheduled")) {
      return err(postErrors.wrongStatus({ status: post.status }));
    }
    if (deps.publishHooks && post.noteId) {
      const gate = await deps.publishHooks.runGates({
        post: postViewOf({ ...post, noteId: post.noteId }, note.content, channel.value.botId),
        phase: "schedule",
      });
      log.debug(
        { tenantId: tenant.tenantId, postId: post.id, state: gate.state, phase: "schedule" },
        "publish gate result",
      );
      if (gate.state === "blocked") {
        return err(new DomainError(gate.code, gate.messageKey, gate.params ?? {}));
      }
    }
    return channel;
  }

  async function schedule(
    tenant: TenantContext,
    postId: string,
    at: Date,
    permission: "schedule" | "publish_now",
  ): PostResult {
    const post = await postRepository.findPostById(db, tenant.tenantId, postId);
    if (!post) return err(postErrors.notFound());
    const guard = await assertCanSchedule(tenant, post, permission);
    if (!guard.ok) return guard;

    const updated = await db.transaction(async (tx) => {
      const locked = await postRepository.findPostByIdForUpdate(tx, postId);
      if (!locked || locked.tenantId !== tenant.tenantId) return err(postErrors.notFound());
      if (locked.status === "publishing") return err(scheduleErrors.inProgress());
      if (!canTransition(locked.status, "scheduled")) {
        return err(postErrors.wrongStatus({ status: locked.status }));
      }
      const row = await postRepository.updatePost(tx, tenant.tenantId, postId, {
        status: "scheduled",
        publishAt: at,
        lastErrorCode: null,
      });
      if (!row) return err(postErrors.notFound());
      await postEventRepository.insertEvent(tx, {
        postId,
        tenantId: tenant.tenantId,
        type: locked.status === "scheduled" ? "rescheduled" : "scheduled",
        actor: tenant.actorTelegramId,
        details: { publishAt: at.toISOString(), channelId: row.channelId },
      });
      return ok({ row, previous: locked });
    });
    if (!updated.ok) return updated;
    const { row, previous } = updated.value;
    await emitChanged(row, previous.status === "scheduled" ? "rescheduled" : "scheduled");

    const job = await scheduleJob(
      deps.publishQueue,
      PUBLISH_JOB,
      { postId } satisfies PublishJobData,
      { jobId: jobIdFor("publish", postId), delayMs: Math.max(0, at.getTime() - clock.nowMs()) },
    );
    log.info(
      {
        ...tenantLogContext(tenant),
        postId,
        channelId: row.channelId,
        publishAt: at.toISOString(),
        jobStatus: job.status,
      },
      "post scheduled",
    );
    if (previous.status === "scheduled") await deps.followUps.afterUnschedule(previous);
    if (job.status === "active") {
      // The running job re-reads `publish_at` and treats itself as early (Task 22).
      log.warn({ postId }, "publish job active during reschedule");
      return err(scheduleErrors.inProgress());
    }
    return ok(row);
  }

  return {
    async chooseChannel(tenant, postId, channelNo) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (!CHANNEL_SETTABLE.includes(post.status)) {
        return err(postErrors.wrongStatus({ status: post.status }));
      }
      if (!(await deps.canEdit(tenant, post))) return err(postErrors.forbidden());
      const channel = await channels.getChannelByNumber(tenant, channelNo);
      if (!channel) return err(channelNotFound());
      const permitted = await channels.requirePermission(tenant, channel.id, "create");
      if (!permitted.ok) return permitted;
      const rights = await channels.requireRights(tenant, channel.id, ["publish"]);
      if (!rights.ok) return rights;
      const defaults = await hooks().defaultOptions({
        tenantId: tenant.tenantId,
        channelId: channel.id,
        profile: post.kind,
      });
      const row = await db.transaction(async (tx) => {
        const updated = await postRepository.updatePost(tx, tenant.tenantId, postId, {
          channelId: channel.id,
          options: mergeDefaults(post.options, defaults),
        });
        await postEventRepository.insertEvent(tx, {
          postId,
          tenantId: tenant.tenantId,
          type: "channel_set",
          actor: tenant.actorTelegramId,
          details: { channelId: channel.id },
        });
        return updated;
      });
      if (!row) return err(postErrors.notFound());
      await emitChanged(row, "rescheduled");
      log.info({ ...tenantLogContext(tenant), postId, channelId: channel.id }, "post channel set");
      return ok(row);
    },

    async scheduleAt(tenant, postId, at) {
      const now = clock.nowMs();
      if (at.getTime() <= now + MIN_LEAD_MS) return err(scheduleErrors.inPast());
      if (at.getTime() > now + MAX_AHEAD_MS) return err(scheduleErrors.tooFar());
      return schedule(tenant, postId, at, "schedule");
    },

    async publishNow(tenant, postId) {
      return schedule(tenant, postId, clock.now(), "publish_now");
    },

    async scheduleNextSlot(tenant, postId) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (!post.channelId) return err(scheduleErrors.channelMissing());
      const channel = await channels.getChannel(tenant, post.channelId);
      if (!channel) return err(channelNotFound());
      const profile = post.kind === "ad" ? "ad" : "regular";
      const slots = await slotRepository.listSlots(db, tenant.tenantId, channel.id, profile);
      if (slots.length === 0) return err(scheduleErrors.slotsEmpty());

      const now = clock.nowMs();
      const taken = await postRepository.listTakenTimes(
        db,
        channel.id,
        new Date(now),
        new Date(now + (SLOT_HORIZON_DAYS + 1) * DAY_MS),
      );
      const own = post.status === "scheduled" ? post.publishAt?.getTime() : undefined;
      const ownIndex = own === undefined ? -1 : taken.findIndex((date) => date.getTime() === own);
      if (ownIndex !== -1) taken.splice(ownIndex, 1);

      const slotAt = findNextFreeSlot(
        slots,
        taken,
        new Date(now + SLOT_LEAD_MS),
        channel.timezone,
        SLOT_HORIZON_DAYS,
      );
      if (!slotAt) return err(scheduleErrors.slotsFull());
      log.debug({ channelId: channel.id, slotAt: slotAt.toISOString() }, "next slot found");
      return schedule(tenant, postId, slotAt, "schedule");
    },

    async cancel(tenant, postId) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (post.status === "publishing") return err(scheduleErrors.inProgress());
      if (post.status !== "scheduled" || !post.channelId) {
        return err(postErrors.wrongStatus({ status: post.status }));
      }
      const role = await channels.requirePermission(tenant, post.channelId, "schedule");
      if (!role.ok) return role;
      if (role.value === "author" && post.editorTelegramUserId !== tenant.actorTelegramId) {
        return err(postErrors.forbidden());
      }

      const jobId = jobIdFor("publish", postId);
      const job = await deps.publishQueue.getJob(jobId);
      if (job) {
        if ((await job.getState()) === "active") return err(scheduleErrors.inProgress());
        const removed = await deps.publishQueue.remove(jobId);
        if (removed === 0 && (await job.getState()) === "active") {
          return err(scheduleErrors.inProgress());
        }
      }

      const updated = await db.transaction(async (tx) => {
        const locked = await postRepository.findPostByIdForUpdate(tx, postId);
        if (!locked || locked.tenantId !== tenant.tenantId) return err(postErrors.notFound());
        if (locked.status !== "scheduled") {
          return locked.status === "publishing"
            ? err(scheduleErrors.inProgress())
            : err(postErrors.wrongStatus({ status: locked.status }));
        }
        const row = await postRepository.updatePost(tx, tenant.tenantId, postId, {
          status: "cancelled",
          publishAt: null,
        });
        await postEventRepository.insertEvent(tx, {
          postId,
          tenantId: tenant.tenantId,
          type: "cancelled",
          actor: tenant.actorTelegramId,
        });
        return row ? ok(row) : err(postErrors.notFound());
      });
      if (!updated.ok) return updated;
      await emitChanged(updated.value, "cancelled");
      log.info({ ...tenantLogContext(tenant), postId }, "post cancelled");
      await deps.followUps.afterUnschedule(post);
      if (post.options.repeat) await deps.repeat?.stopRepeat(postId, "parent_cancelled");
      return updated;
    },

    async markPublished(tenant, postId) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (!(await deps.canEdit(tenant, post))) return err(postErrors.forbidden());
      const updated = await db.transaction(async (tx) => {
        const locked = await postRepository.findPostByIdForUpdate(tx, postId);
        if (!locked || locked.tenantId !== tenant.tenantId) return err(postErrors.notFound());
        if (locked.status !== "unknown") {
          return err(postErrors.wrongStatus({ status: locked.status }));
        }
        const row = await postRepository.updatePost(tx, tenant.tenantId, postId, {
          status: "published",
          publishedAt: clock.now(),
          lastErrorCode: null,
        });
        await postEventRepository.insertEvent(tx, {
          postId,
          tenantId: tenant.tenantId,
          type: "marked_published",
          actor: tenant.actorTelegramId,
        });
        return row ? ok(row) : err(postErrors.notFound());
      });
      if (updated.ok) {
        await emitChanged(updated.value, "published");
        log.info({ ...tenantLogContext(tenant), postId }, "post marked published");
      }
      return updated;
    },
  };
}
