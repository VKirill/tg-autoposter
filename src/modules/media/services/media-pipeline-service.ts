import type { Queue } from "bullmq";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import { DomainError, err, ok, type TenantContext } from "../../../shared/index.js";
import type { ChannelsModule } from "../../channels/index.js";
import type {
  PostMenuContribution,
  PostView,
  PublishContentTransformer,
  PublishGate,
  PublishGateInput,
  PublishGateResult,
  PostsModule,
} from "../../posts/index.js";
import type { TemplatesModule } from "../../templates/index.js";
import { watermarkSettingsHash } from "../../templates/index.js";
import { mediaKey, WATERMARKABLE } from "../models/media-plan.js";
import { mediaJobsRepository } from "../repositories/media-jobs-repository.js";
import { processedMediaRepository } from "../repositories/processed-media-repository.js";

export interface MediaPipelineDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly mediaQueue: Queue;
  readonly posts: Pick<PostsModule, "api" | "getPostView" | "wakePublish">;
  readonly templates: TemplatesModule;
  readonly channels: Pick<ChannelsModule, "api">;
}

const KIND = "watermark" as const;
const watermarkable = new Set<string>(WATERMARKABLE);

type WatermarkState = "ready" | "processing" | "failed" | "skipped" | "pending" | "none";

function error(code: string, messageKey: string) {
  return err(new DomainError(code, messageKey));
}

async function facts(deps: MediaPipelineDeps, post: PostView) {
  if (!post.channelId) return null;
  const items = post.content.media.filter((item) => watermarkable.has(item.type));
  if (items.length === 0) return null;
  const settings = await deps.templates.services.watermarks.getWatermark(
    post.tenantId,
    post.channelId,
    post.profile,
  );
  if (!settings) return null;
  const settingsHash = watermarkSettingsHash(settings);
  const key = mediaKey(post.content);
  const rows = await processedMediaRepository.listForPost(
    deps.db,
    post.tenantId,
    post.id,
    KIND,
    settingsHash,
  );
  const done = new Set(rows.map((row) => row.originalFileUniqueId));
  return {
    settings,
    settingsHash,
    mediaKey: key,
    rows,
    done,
    complete: items.every((i) => done.has(i.fileUniqueId)),
  };
}

async function stateFor(deps: MediaPipelineDeps, post: PostView): Promise<WatermarkState> {
  const current = await facts(deps, post);
  if (!current) return "none";
  if (current.complete) return "ready";
  const job = await mediaJobsRepository.get(deps.db, post.tenantId, post.id, KIND);
  if (
    job?.status === "failed" &&
    job.mediaKey === current.mediaKey &&
    job.settingsHash === current.settingsHash
  )
    return "failed";
  if (job?.status === "skipped" && job.mediaKey === current.mediaKey) return "skipped";
  if (
    (job?.status === "queued" || job?.status === "processing") &&
    job.mediaKey === current.mediaKey &&
    job.settingsHash === current.settingsHash
  )
    return "processing";
  return "pending";
}

async function enqueue(deps: MediaPipelineDeps, post: PostView, hash: string, key: string) {
  await mediaJobsRepository.upsertQueued(deps.db, {
    tenantId: post.tenantId,
    postId: post.id,
    kind: KIND,
    mediaKey: key,
    settingsHash: hash,
    requestedBy: post.editorTelegramUserId,
  });
  await scheduleJob(
    deps.mediaQueue,
    "watermark",
    { tenantId: post.tenantId, postId: post.id },
    {
      jobId: jobIdFor("watermark", post.id),
      delayMs: 0,
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
    },
  );
}

export function createMediaPipelineService(deps: MediaPipelineDeps) {
  const log = deps.logger.child({ component: "media-pipeline" });

  const publishGate: PublishGate = {
    name: "media-watermark",
    async check(input: PublishGateInput): Promise<PublishGateResult> {
      const current = await facts(deps, input.post);
      if (!current || current.complete) return { state: "ready" };
      const job = await mediaJobsRepository.get(deps.db, input.post.tenantId, input.post.id, KIND);
      if (job?.status === "skipped" && job.mediaKey === current.mediaKey) return { state: "ready" };
      if (
        job?.status === "failed" &&
        job.mediaKey === current.mediaKey &&
        job.settingsHash === current.settingsHash
      ) {
        return {
          state: "blocked",
          code: `media_${job.errorCode ?? "failed"}`,
          messageKey: "media-publish-blocked",
          params: { postNo: input.post.number },
        };
      }
      if (
        (job?.status === "queued" || job?.status === "processing") &&
        job.mediaKey === current.mediaKey &&
        job.settingsHash === current.settingsHash
      ) {
        return input.phase === "schedule"
          ? { state: "ready" }
          : { state: "wait", reasonCode: "watermark_processing" };
      }
      try {
        await enqueue(deps, input.post, current.settingsHash, current.mediaKey);
      } catch (error_) {
        log.warn({ err: error_, postId: input.post.id }, "watermark enqueue failed");
      }
      return input.phase === "schedule"
        ? { state: "ready" }
        : { state: "wait", reasonCode: "watermark_enqueued" };
    },
  };

  const contentTransformer: PublishContentTransformer = {
    name: "media-watermark",
    async transform({ post, content }) {
      const current = await facts(deps, post);
      if (!current) return content;
      const byOriginal = new Map(current.rows.map((row) => [row.originalFileUniqueId, row]));
      return {
        ...content,
        media: content.media.map((item) => {
          const row = byOriginal.get(item.fileUniqueId);
          if (!row) return item;
          return {
            ...item,
            fileId: row.processedFileId,
            fileUniqueId: row.processedFileUniqueId,
            width: row.width,
            height: row.height,
            duration: row.durationSec ?? undefined,
            sizeBytes: row.sizeBytes ?? undefined,
          };
        }),
      };
    },
  };

  async function load(ctx: TenantContext, postNo: number) {
    const lookup = await deps.posts.api.findPostByNumber(ctx.tenantId, postNo);
    if (!lookup?.channelId) return error("post_not_found", "posts-error-not-found");
    const allowed = await deps.channels.api.requirePermission(ctx, lookup.channelId, "schedule");
    if (!allowed.ok) return err(allowed.error);
    const view = await deps.posts.getPostView(ctx.tenantId, lookup.id);
    return view ? ok(view) : error("post_not_found", "posts-error-not-found");
  }

  async function retry(ctx: TenantContext, postNo: number) {
    const view = await load(ctx, postNo);
    if (!view.ok) return view;
    const current = await facts(deps, view.value);
    const key = mediaKey(view.value.content);
    await mediaJobsRepository.upsertQueued(deps.db, {
      tenantId: view.value.tenantId,
      postId: view.value.id,
      kind: KIND,
      mediaKey: key,
      settingsHash: current?.settingsHash ?? null,
      requestedBy: ctx.actorTelegramId,
    });
    await enqueue(deps, view.value, current?.settingsHash ?? "", key);
    return ok(undefined);
  }

  async function skip(ctx: TenantContext, postNo: number) {
    const view = await load(ctx, postNo);
    if (!view.ok) return view;
    await mediaJobsRepository.markSkipped(deps.db, view.value.tenantId, view.value.id, KIND);
    await deps.posts.wakePublish(view.value.tenantId, view.value.id);
    return ok(undefined);
  }

  const menuContribution: PostMenuContribution = {
    id: "media-watermark",
    order: 200,
    async buttons(view, _actor, t) {
      if ((await stateFor(deps, view)) !== "failed") return [];
      return [
        [
          { text: t("media-btn-retry"), callback_data: `md|${view.number}|r` },
          { text: t("media-btn-skip"), callback_data: `md|${view.number}|s` },
        ],
      ];
    },
    async cardLines(view, _actor, t) {
      const state = await stateFor(deps, view);
      return state === "none" ? [] : [t(`media-card-watermark-${state}`)];
    },
  };

  return { publishGate, contentTransformer, menuContribution, retry, skip, stateFor };
}
