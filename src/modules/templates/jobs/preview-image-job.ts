import { mkdir } from "node:fs/promises";

import type { Job } from "bullmq";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, type JobRegistration } from "../../../infrastructure/queue/index.js";
import {
  fetchTelegramFile,
  TelegramFileTooBigError,
} from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import type { PostsApi, SystemPostView } from "../../posts/index.js";

export const PREVIEW_IMAGE_JOB = "preview-image";
export const PREVIEW_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export interface PreviewImageData {
  readonly postId: string;
}

export interface PreviewImageJobDeps {
  readonly posts: Pick<PostsApi, "getPostForSystem" | "setLongFormat" | "refreshPreview">;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly mediaDir: string;
  readonly apiRoot: string;
  readonly logger: Logger;
}

function tenantOf(post: SystemPostView): TenantContext {
  return {
    tenantId: post.tenantId,
    botId: post.botId ?? "",
    actorTelegramId: post.editorTelegramUserId,
    role: "author",
  };
}

export function previewImageJob(deps: PreviewImageJobDeps): JobRegistration {
  const log = deps.logger.child({ job: PREVIEW_IMAGE_JOB });

  async function notify(
    post: SystemPostView,
    key: string,
    params: Record<string, string | number> = {},
  ) {
    if (!post.botId) return;
    const handle = await deps.getBotApi(post.botId);
    if (!handle) return;
    const locale = await deps.directory.getUserLocale(post.editorTelegramUserId);
    await handle.api.sendMessage(post.editorTelegramUserId, deps.i18n.t(locale, key, params));
  }

  return {
    queue: "media",
    name: PREVIEW_IMAGE_JOB,
    async handle(job: Job<PreviewImageData>) {
      const post = await deps.posts.getPostForSystem(job.data.postId);
      if (!post?.content || !post.botId) {
        log.warn({ postId: job.data.postId }, "preview image download failed");
        throw new Error("post or bot missing");
      }
      const tenant = tenantOf(post);
      try {
        const first = post.content.media[0];
        if (!first || first.type !== "photo") throw new Error("link preview needs one photo");
        const handle = await deps.getBotApi(post.botId);
        if (!handle) throw new Error("bot unavailable");
        await mkdir(`${deps.mediaDir}/previews`, { recursive: true });
        const destination = `${deps.mediaDir}/previews/${post.id}.jpg`;
        const downloaded = await fetchTelegramFile(handle.api, first.fileId, destination, {
          maxBytes: PREVIEW_IMAGE_MAX_BYTES,
          apiRoot: deps.apiRoot,
        });
        log.info({ postId: post.id, bytes: downloaded.bytes }, "preview image stored");
        const changed = await deps.posts.setLongFormat(tenant, post.id, "link_preview");
        if (!changed.ok) throw changed.error;
        await deps.posts.refreshPreview(tenant, post.id);
        return { stored: true, bytes: downloaded.bytes };
      } catch (error) {
        if (error instanceof TelegramFileTooBigError) {
          log.warn({ postId: post.id, fileSize: error.fileSize }, "preview image too big");
          await notify(post, "templates-long-preview-too-big");
          return { skipped: "too_big" };
        }
        log.error({ postId: post.id, err: error }, "preview image download failed");
        const attempts = job.opts.attempts ?? 1;
        if (job.attemptsMade + 1 >= attempts) {
          await notify(post, "templates-long-preview-failed", { postNo: post.number });
        }
        throw error;
      }
    },
  };
}

export function previewImageJobId(postId: string): string {
  return jobIdFor(PREVIEW_IMAGE_JOB, postId);
}
