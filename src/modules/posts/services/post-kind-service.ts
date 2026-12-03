import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  err,
  ok,
  tenantLogContext,
  type DomainError,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostOptions } from "../models/post-options.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository } from "../repositories/post-repository.js";
import type { PostRow } from "../schema.js";
import { postErrors } from "./post-errors.js";
import { identityRenderHooks, type RenderHooksRef } from "./render-hooks.js";
import type { ScheduleEvents } from "./schedule-events.js";

export interface PostKindServiceDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "requirePermission" | "hasAnyPermission" | "getChannel">;
  readonly logger: Logger;
  /** Template defaults by profile; identity until templates registers its hooks. */
  readonly hooks?: RenderHooksRef;
  /** Task 26 lifecycle path; called after a kind change of a scheduled post. */
  readonly syncFollowUps?: (post: PostRow) => Promise<void>;
  /** Committed schedule changes; absent in isolated service unit tests. */
  readonly scheduleEvents?: Pick<ScheduleEvents, "emit">;
}

export interface PostKindService {
  setPostKind(
    ctx: TenantContext,
    postId: string,
    kind: "regular" | "ad",
  ): Promise<Result<void, DomainError>>;
}

async function mayChangeKind(
  channels: PostKindServiceDeps["channels"],
  ctx: TenantContext,
  post: PostRow,
): Promise<boolean> {
  if (ctx.role === "owner" || ctx.role === "admin") return true;
  const ownPost = post.editorTelegramUserId === ctx.actorTelegramId;
  if (post.channelId) {
    if (ownPost && (await channels.requirePermission(ctx, post.channelId, "create")).ok) {
      return true;
    }
    return (await channels.requirePermission(ctx, post.channelId, "edit_any")).ok;
  }
  if (ownPost) return channels.hasAnyPermission(ctx, "create");
  return channels.hasAnyPermission(ctx, "edit_any");
}

function replacementOptions(current: PostOptions, defaults: Partial<PostOptions>): PostOptions {
  const next: PostOptions = { ...defaults };
  if ("topicThreadId" in current) next.topicThreadId = current.topicThreadId ?? null;
  if ("repeat" in current) next.repeat = current.repeat ?? null;
  return next;
}

/** Switches a draft/scheduled post between the regular and ad template profiles. */
export function createPostKindService(deps: PostKindServiceDeps): PostKindService {
  const log = deps.logger.child({ component: "post-kind" });
  const hooks = () => deps.hooks?.current ?? identityRenderHooks;

  return {
    async setPostKind(ctx, postId, kind) {
      const post = await postRepository.findPostById(deps.db, ctx.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (post.status !== "draft" && post.status !== "scheduled") {
        return err(postErrors.wrongStatus({ status: post.status }));
      }
      if (!(await mayChangeKind(deps.channels, ctx, post))) return err(postErrors.forbidden());
      if (post.kind === kind) return ok(undefined);

      const channel = post.channelId ? await deps.channels.getChannel(ctx, post.channelId) : null;
      const defaults = channel
        ? await hooks().defaultOptions({
            tenantId: ctx.tenantId,
            channelId: channel.id,
            profile: kind,
          })
        : {};
      const options = replacementOptions(post.options, defaults);

      const updated = await deps.db.transaction(async (tx) => {
        const locked = await postRepository.findPostByIdForUpdate(tx, postId);
        if (!locked || locked.tenantId !== ctx.tenantId) return null;
        if (locked.status !== "draft" && locked.status !== "scheduled") return null;
        const row = await postRepository.updatePost(tx, ctx.tenantId, postId, {
          kind,
          options,
        });
        if (!row) return null;
        await postEventRepository.insertEvent(tx, {
          postId,
          tenantId: ctx.tenantId,
          type: "kind_changed",
          actor: ctx.actorTelegramId,
          details: { from: locked.kind, to: kind },
        });
        return row;
      });
      if (!updated) return err(postErrors.notFound());
      if (updated.channelId && deps.scheduleEvents) {
        await deps.scheduleEvents.emit({
          tenantId: updated.tenantId,
          channelId: updated.channelId,
          postId: updated.id,
          reason: "kind_changed",
        });
      }
      if (updated.status === "scheduled" && deps.syncFollowUps) {
        await deps.syncFollowUps(updated);
      }
      log.info(
        { ...tenantLogContext(ctx), postId, from: post.kind, to: kind },
        "post kind changed",
      );
      return ok(undefined);
    },
  };
}
