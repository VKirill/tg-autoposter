import type { Logger } from "../../../infrastructure/logger/index.js";
import { MINUTE_MS, type Clock, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostOptions } from "../models/post-options.js";
import type { PostEventType } from "../models/post-status.js";
import type { PostRow } from "../schema.js";
import type { LifecycleService } from "./lifecycle-service.js";
import type { ScheduleService } from "./schedule-service.js";
import type { ScheduleEvents } from "./schedule-events.js";

export type BatchAction =
  | { readonly kind: "shift"; readonly deltaMinutes: number }
  | {
      readonly kind: "set-options";
      readonly patch: Partial<
        Pick<PostOptions, "pin" | "unpinAfterMinutes" | "deleteAfterMinutes" | "silent" | "protect">
      >;
    }
  | { readonly kind: "cancel" };

export type BatchSkipReason =
  "not_scheduled" | "forbidden" | "in_past" | "invalid_options" | "not_found" | "failed";

export interface BatchResult {
  readonly changed: number;
  readonly skipped: readonly { readonly postNo: number; readonly reason: BatchSkipReason }[];
}

export interface BatchServiceDeps {
  findPost(tenant: TenantContext, postNumber: number): Promise<PostRow | null>;
  recordEvent(post: PostRow, type: PostEventType, actor: number): Promise<void>;
  readonly schedule: Pick<ScheduleService, "scheduleAt" | "cancel">;
  readonly lifecycle: Pick<LifecycleService, "updatePostOptions">;
  readonly channels: Pick<ChannelsApi, "requirePermission">;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Committed batch schedule changes; absent in isolated service unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

export interface BatchService {
  apply(
    tenant: TenantContext,
    postNumbers: readonly number[],
    action: BatchAction,
  ): Promise<BatchResult>;
}

const EVENT: Readonly<Record<BatchAction["kind"], PostEventType>> = {
  shift: "batch_shift",
  "set-options": "batch_set_options",
  cancel: "batch_cancel",
};

/** Applies one action to the selected scheduled posts; each post succeeds or fails alone. */
export function createBatchService(deps: BatchServiceDeps): BatchService {
  const log = deps.logger.child({ component: "batch" });

  async function mayEdit(tenant: TenantContext, post: PostRow): Promise<boolean> {
    if (tenant.role === "owner" || tenant.role === "admin") return true;
    if (!post.channelId) return false;
    if ((await deps.channels.requirePermission(tenant, post.channelId, "edit_any")).ok) return true;
    return (
      post.editorTelegramUserId === tenant.actorTelegramId &&
      (await deps.channels.requirePermission(tenant, post.channelId, "schedule")).ok
    );
  }

  /** null = changed; otherwise the reason the post was skipped. */
  async function applyOne(
    tenant: TenantContext,
    post: PostRow,
    action: BatchAction,
  ): Promise<BatchSkipReason | null> {
    switch (action.kind) {
      case "shift": {
        const at = new Date((post.publishAt?.getTime() ?? 0) + action.deltaMinutes * MINUTE_MS);
        if (at.getTime() < deps.clock.nowMs() + MINUTE_MS) return "in_past";
        const result = await deps.schedule.scheduleAt(tenant, post.id, at);
        if (!result.ok) return result.error.code === "post_forbidden" ? "forbidden" : "failed";
        return null;
      }
      case "set-options": {
        const result = await deps.lifecycle.updatePostOptions(tenant, post.id, action.patch);
        if (result.ok) return null;
        return Array.isArray(result.error) ? "invalid_options" : "failed";
      }
      case "cancel": {
        const result = await deps.schedule.cancel(tenant, post.id);
        return result.ok ? null : "failed";
      }
    }
  }

  return {
    async apply(tenant, postNumbers, action) {
      let changed = 0;
      const skipped: { postNo: number; reason: BatchSkipReason }[] = [];
      const skip = (postNo: number, reason: BatchSkipReason, postId?: string) => {
        skipped.push({ postNo, reason });
        log.debug({ postId: postId ?? null, postNo, reason }, "batch item skipped");
      };

      for (const postNo of postNumbers) {
        const post = await deps.findPost(tenant, postNo);
        if (!post) {
          skip(postNo, "not_found");
          continue;
        }
        if (post.status !== "scheduled") {
          skip(postNo, "not_scheduled", post.id);
          continue;
        }
        try {
          if (!(await mayEdit(tenant, post))) {
            skip(postNo, "forbidden", post.id);
            continue;
          }
          const reason = await applyOne(tenant, post, action);
          if (reason) {
            skip(postNo, reason, post.id);
            continue;
          }
          await deps.recordEvent(post, EVENT[action.kind], tenant.actorTelegramId);
          if (post.channelId && deps.scheduleEvents) {
            await deps.scheduleEvents.emit({
              tenantId: post.tenantId,
              channelId: post.channelId,
              postId: post.id,
              reason: "batch",
            });
          }
          changed += 1;
        } catch (error) {
          log.error({ err: error, postId: post.id }, "batch item failed");
          skip(postNo, "failed", post.id);
        }
      }

      log.info(
        {
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          action: action.kind,
          changed,
          skipped: skipped.length,
        },
        "batch applied",
      );
      return { changed, skipped };
    },
  };
}
