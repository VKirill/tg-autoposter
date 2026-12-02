import type { Queue } from "bullmq";
import type { InlineKeyboardButton } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import { DomainError, err, ok, type TenantContext } from "../../../shared/index.js";
import type { ChannelsModule } from "../../channels/index.js";
import type { MediaItem, PostsModule, PostView, Translate } from "../../posts/index.js";
import { mediaKey } from "../models/media-plan.js";
import { slideshowEligibility } from "../models/slideshow-plan.js";
import { mediaJobsRepository, type MediaJobRow } from "../repositories/media-jobs-repository.js";

export interface SlideshowServiceDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly mediaQueue: Queue;
  readonly posts: Pick<PostsModule, "api" | "getPostView" | "replaceDraftMedia">;
  readonly channels: Pick<ChannelsModule, "api">;
}

export interface SlideshowJobDetails {
  readonly originalMedia: MediaItem[];
  readonly resultMediaKey?: string;
}

const ACTIVE = new Set(["queued", "processing"]);

function error(code: string, messageKey: string, params = {}) {
  return err(new DomainError(code, messageKey, params));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mediaItems(value: unknown): MediaItem[] | null {
  if (!Array.isArray(value)) return null;
  const valid = value.every((item) => {
    if (!isRecord(item)) return false;
    return (
      typeof item.type === "string" &&
      typeof item.fileId === "string" &&
      typeof item.fileUniqueId === "string"
    );
  });
  return valid ? value.map((item) => ({ ...(item as MediaItem) })) : null;
}

export function slideshowJobDetails(value: unknown): SlideshowJobDetails | null {
  if (!isRecord(value)) return null;
  const originalMedia = mediaItems(value.originalMedia);
  if (!originalMedia) return null;
  return {
    originalMedia,
    ...(typeof value.resultMediaKey === "string" ? { resultMediaKey: value.resultMediaKey } : {}),
  };
}

export function createSlideshowService(deps: SlideshowServiceDeps) {
  const log = deps.logger.child({ component: "slideshow-service" });

  async function permission(ctx: TenantContext, view: PostView) {
    if (!view.channelId) {
      return error("post_channel_missing", "posts-error-channel-missing");
    }
    const access = await deps.channels.api.getEffectiveRole(ctx, view.channelId);
    const own = view.editorTelegramUserId === ctx.actorTelegramId;
    const allowed =
      access?.permissions.has("edit_any") === true ||
      (own && access?.permissions.has("create") === true);
    if (!allowed) {
      return error("permission_forbidden", "channels-error-forbidden", {
        permission: own ? "create" : "edit_any",
      });
    }
    return ok(true);
  }

  async function load(ctx: TenantContext, postNo: number) {
    const lookup = await deps.posts.api.findPostByNumber(ctx.tenantId, postNo);
    if (!lookup) return error("post_not_found", "posts-error-not-found");
    const view = await deps.posts.getPostView(ctx.tenantId, lookup.id);
    if (!view) return error("post_not_found", "posts-error-not-found");
    if (view.status !== "draft" && view.status !== "scheduled") {
      return error("post_wrong_status", "posts-error-wrong-status", { status: view.status });
    }
    const allowed = await permission(ctx, view);
    if (!allowed.ok) return allowed;
    return ok(view);
  }

  async function jobsFor(view: PostView): Promise<{
    readonly watermark: MediaJobRow | null;
    readonly slideshow: MediaJobRow | null;
    readonly active: boolean;
  }> {
    const [watermark, slideshow] = await Promise.all([
      mediaJobsRepository.get(deps.db, view.tenantId, view.id, "watermark"),
      mediaJobsRepository.get(deps.db, view.tenantId, view.id, "slideshow"),
    ]);
    return {
      watermark,
      slideshow,
      active:
        (watermark !== null && ACTIVE.has(watermark.status)) ||
        (slideshow !== null && ACTIVE.has(slideshow.status)),
    };
  }

  function undoState(view: PostView, job: MediaJobRow | null) {
    const details = slideshowJobDetails(job?.details);
    const possible =
      job?.status === "done" &&
      details?.resultMediaKey === mediaKey(view.content) &&
      details !== null;
    return { details, possible };
  }

  async function request(ctx: TenantContext, postNo: number) {
    const loaded = await load(ctx, postNo);
    if (!loaded.ok) return loaded;
    const view = loaded.value;
    const eligibility = slideshowEligibility(view.content);
    if (!eligibility.ok) {
      return error(`slideshow_${eligibility.reason}`, `media-slideshow-${eligibility.reason}`);
    }
    const jobs = await jobsFor(view);
    if (jobs.active) return error("media_slideshow_busy", "media-slideshow-busy");

    const key = mediaKey(view.content);
    await mediaJobsRepository.upsertQueued(deps.db, {
      tenantId: view.tenantId,
      postId: view.id,
      kind: "slideshow",
      mediaKey: key,
      settingsHash: null,
      details: { originalMedia: view.content.media.map((media) => ({ ...media })) },
      requestedBy: ctx.actorTelegramId,
    });
    await scheduleJob(
      deps.mediaQueue,
      "slideshow",
      { tenantId: view.tenantId, postId: view.id },
      {
        jobId: jobIdFor("slideshow", view.id),
        delayMs: 0,
        attempts: 3,
        backoff: { type: "exponential", delay: 10_000 },
      },
    );
    return ok({ count: view.content.media.length });
  }

  async function undo(ctx: TenantContext, postNo: number) {
    const loaded = await load(ctx, postNo);
    if (!loaded.ok) return loaded;
    const view = loaded.value;
    const job = await mediaJobsRepository.get(deps.db, view.tenantId, view.id, "slideshow");
    const { details, possible } = undoState(view, job);
    if (!possible || !details?.resultMediaKey) {
      return error("slideshow_undo_unavailable", "media-slideshow-undo-unavailable");
    }
    const replaced = await deps.posts.replaceDraftMedia(
      ctx,
      view.id,
      details.originalMedia,
      details.resultMediaKey,
    );
    if (!replaced.ok) return err(replaced.error);
    await mediaJobsRepository.markCancelled(deps.db, view.tenantId, view.id, "slideshow");
    log.info(
      { tenantId: view.tenantId, botId: view.botId, postId: view.id, jobId: job?.id ?? "" },
      "slideshow undone",
    );
    return ok(undefined);
  }

  async function menuButtons(
    view: PostView,
    actor: TenantContext,
    t: Translate,
  ): Promise<InlineKeyboardButton[][]> {
    if (view.status !== "draft" && view.status !== "scheduled") return [];
    if (!view.channelId) return [];
    const allowed = await permission(actor, view);
    if (!allowed.ok) return [];
    const jobs = await jobsFor(view);
    if (undoState(view, jobs.slideshow).possible) {
      return [
        [
          {
            text: t("media-btn-slideshow-undo"),
            callback_data: `md|${view.number}|su`,
          },
        ],
      ];
    }
    if (jobs.active) return [];
    if (slideshowEligibility(view.content).ok) {
      return [
        [
          {
            text: t("media-btn-slideshow"),
            callback_data: `md|${view.number}|ss`,
          },
        ],
      ];
    }
    return [];
  }

  return { request, undo, menuButtons };
}
