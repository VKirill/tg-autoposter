import { stat } from "node:fs/promises";
import { join } from "node:path";

import { DelayedError, type Job } from "bullmq";
import { GrammyError, InputFile } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  downloadTelegramFile,
  fitIntoCanvas,
  MediaError,
  probe,
  readImageInfo,
  runFfmpeg,
  withTempDir,
  type MediaFileLimits,
} from "../../../infrastructure/media/index.js";
import {
  deferJob,
  type BotRateLimiter,
  type JobRegistration,
} from "../../../infrastructure/queue/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, ChannelsModule } from "../../channels/index.js";
import type { MediaItem, PostsModule, PostView } from "../../posts/index.js";
import { mediaKey } from "../models/media-plan.js";
import { buildSlideshowArgs, canvasFor, slideshowDurationSec } from "../models/slideshow-plan.js";
import { mediaJobsRepository } from "../repositories/media-jobs-repository.js";
import { processedMediaRepository } from "../repositories/processed-media-repository.js";

export const SLIDESHOW_JOB = "slideshow";
export interface SlideshowJobData {
  readonly tenantId: string;
  readonly postId: string;
}

export interface SlideshowJobDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: { readonly mediaDir: string };
  readonly fileLimits: MediaFileLimits;
  readonly rateLimiter: BotRateLimiter;
  readonly getBotApi: BotApiProvider;
  readonly posts: PostsModule;
  readonly channels: Pick<ChannelsModule, "api">;
  readonly notifyUser: (n: {
    tenantId: string;
    botId: string;
    telegramUserId: number;
    key: string;
    params?: Record<string, string | number>;
    buttons?: InlineKeyboardButton[][];
  }) => Promise<void>;
  readonly i18n?: I18n;
  readonly getUserLocale?: (telegramUserId: number) => Promise<Locale>;
}

const TERMINAL = new Set([
  "file_too_big_cloud",
  "file_too_big",
  "upload_too_big",
  "unsupported_media",
  "font_missing",
  "ffmpeg_missing",
  "editor_chat_unavailable",
  "media_content_changed",
  "post_media_changed",
  "post_forbidden",
  "post_wrong_status",
  "post_not_found",
  "post_content_invalid",
]);

function errorCode(error: unknown): string {
  if (error instanceof GrammyError && error.error_code === 403) return "editor_chat_unavailable";
  return error instanceof MediaError ? error.code : "processing_failed";
}

export function createSlideshowJob(deps: SlideshowJobDeps): JobRegistration {
  async function localeOf(userId: number): Promise<Locale> {
    if (!deps.i18n) return "ru";
    return deps.getUserLocale ? await deps.getUserLocale(userId) : deps.i18n.defaultLocale;
  }

  async function userText(userId: number, key: string, params?: Record<string, string | number>) {
    if (!deps.i18n) return key;
    return deps.i18n.t(await localeOf(userId), key, params);
  }

  async function reasonText(userId: number, code: string): Promise<string> {
    const normalized = code === "post_media_changed" ? "media_content_changed" : code;
    const key = `media-error-${normalized}`;
    if (!deps.i18n) return key;
    const locale = await localeOf(userId);
    return deps.i18n.has(locale, key)
      ? deps.i18n.t(locale, key)
      : deps.i18n.t(locale, "media-error-processing_failed");
  }

  async function notifyFailure(view: PostView, code: string): Promise<void> {
    const reason = await reasonText(view.editorTelegramUserId, code);
    const buttons: InlineKeyboardButton[][] = [
      [
        {
          text: await userText(view.editorTelegramUserId, "media-btn-retry"),
          callback_data: encodeCallbackData("md", view.number, "ss"),
        },
      ],
    ];
    await deps.notifyUser({
      tenantId: view.tenantId,
      botId: view.botId,
      telegramUserId: view.editorTelegramUserId,
      key: "media-slideshow-failed",
      params: { postNo: view.number, reason },
      buttons,
    });
  }

  async function finishFailure(view: PostView, code: string, notify: boolean) {
    await mediaJobsRepository.markFailed(deps.db, view.tenantId, view.id, "slideshow", code);
    if (notify) await notifyFailure(view, code);
    await deps.posts.wakePublish(view.tenantId, view.id);
    return { failed: true as const, code };
  }

  async function requesterContext(view: PostView, requestedBy: number): Promise<TenantContext> {
    const probe: TenantContext = {
      tenantId: view.tenantId,
      botId: view.botId,
      actorTelegramId: requestedBy,
      role: "author",
    };
    const access = view.channelId
      ? await deps.channels.api.getEffectiveRole(probe, view.channelId)
      : null;
    return {
      tenantId: view.tenantId,
      botId: view.botId,
      actorTelegramId: requestedBy,
      role: access?.role ?? (requestedBy === view.editorTelegramUserId ? "author" : "admin"),
    };
  }

  async function handle(job: Job<SlideshowJobData>, token: string | undefined) {
    const { tenantId, postId } = job.data;
    let log = childLogger(deps.logger, { tenantId, postId, jobId: job.id ?? "" });
    const row = await mediaJobsRepository.get(deps.db, tenantId, postId, "slideshow");
    if (!row || (row.status !== "queued" && row.status !== "processing")) return { skipped: true };
    await mediaJobsRepository.markProcessing(deps.db, tenantId, postId, "slideshow");
    const view = await deps.posts.getPostView(tenantId, postId);
    if (!view) {
      await mediaJobsRepository.markFailed(
        deps.db,
        tenantId,
        postId,
        "slideshow",
        "post_not_found",
      );
      return { failed: true as const, code: "post_not_found" };
    }
    log = childLogger(log, { botId: view.botId, channelId: view.channelId });

    try {
      if (mediaKey(view.content) !== row.mediaKey) {
        log.warn(
          { code: "media_content_changed", attempt: job.attemptsMade + 1 },
          "slideshow job failed",
        );
        return await finishFailure(view, "media_content_changed", true);
      }
      if (view.status !== "draft" && view.status !== "scheduled") {
        log.warn(
          { code: "post_wrong_status", attempt: job.attemptsMade + 1 },
          "slideshow job failed",
        );
        return await finishFailure(view, "post_wrong_status", true);
      }
      const bot = await deps.getBotApi(view.botId);
      if (!bot) throw new MediaError("download_failed");
      const photos = view.content.media;
      const started = Date.now();
      log.info({ photos: photos.length }, "slideshow job started");

      const rendered = await withTempDir(
        deps.config.mediaDir,
        `ss-${postId}`,
        async (dir) => {
          const inputs: string[] = [];
          for (const [index, item] of photos.entries()) {
            const inputPath = join(dir, `in-${index}`);
            await downloadTelegramFile(bot.api, item.fileId, inputPath, {
              maxBytes: deps.fileLimits.downloadMaxBytes,
              knownSizeBytes: item.sizeBytes,
              logger: log,
            });
            inputs.push(inputPath);
          }
          const first = inputs[0];
          if (!first) throw new MediaError("unsupported_media");
          const canvas = canvasFor(await readImageInfo(first));
          const frames: string[] = [];
          for (const [index, inputPath] of inputs.entries()) {
            const frame = join(dir, `f${index}.jpg`);
            await fitIntoCanvas(inputPath, frame, canvas);
            frames.push(frame);
          }
          log.debug(
            { canvasWidth: canvas.width, canvasHeight: canvas.height },
            "slideshow frames prepared",
          );

          const output = join(dir, "slideshow.mp4");
          await runFfmpeg(buildSlideshowArgs(frames, canvas, output), {
            timeoutMs: Math.max(60_000, photos.length * 15_000),
            logger: log,
          });
          const renderedProbe = await probe(output, { logger: log });
          const expectedDuration = slideshowDurationSec(photos.length);
          if (
            !renderedProbe.video ||
            renderedProbe.durationSec === null ||
            Math.abs(renderedProbe.durationSec - expectedDuration) > 0.2
          ) {
            throw new MediaError("ffmpeg_failed", {
              expectedSec: expectedDuration,
              actualSec: renderedProbe.durationSec ?? -1,
            });
          }
          const sizeBytes = (await stat(output)).size;
          if (sizeBytes > deps.fileLimits.uploadMaxBytes) {
            throw new MediaError("upload_too_big", { sizeBytes });
          }

          const decision = await deps.rateLimiter.acquire(
            view.botId,
            view.editorTelegramUserId,
            "private",
          );
          if (!decision.ok) return deferJob(job, token, decision.waitMs);
          const duration = Math.round(renderedProbe.durationSec);
          const caption = await userText(view.editorTelegramUserId, "media-slideshow-caption", {
            postNo: view.number,
          });
          const message = await bot.api.sendVideo(
            view.editorTelegramUserId,
            new InputFile(output),
            {
              width: renderedProbe.video.width,
              height: renderedProbe.video.height,
              duration,
              supports_streaming: true,
              disable_notification: true,
              caption,
            },
          );
          if (!message.video) throw new MediaError("processing_failed");
          const media: MediaItem = {
            type: "video",
            fileId: message.video.file_id,
            fileUniqueId: message.video.file_unique_id,
            width: renderedProbe.video.width,
            height: renderedProbe.video.height,
            duration,
            mimeType: "video/mp4",
            sizeBytes,
          };
          return {
            media,
            durationSec: renderedProbe.durationSec,
            width: renderedProbe.video.width,
            height: renderedProbe.video.height,
            sizeBytes,
          };
        },
        log,
      );

      const requestedBy = row.requestedBy ?? view.editorTelegramUserId;
      const replaced = await deps.posts.replaceDraftMedia(
        await requesterContext(view, requestedBy),
        postId,
        [rendered.media],
        row.mediaKey,
      );
      if (!replaced.ok) {
        log.warn(
          { code: replaced.error.code, attempt: job.attemptsMade + 1 },
          "slideshow job failed",
        );
        return await finishFailure(view, replaced.error.code, true);
      }

      const resultMediaKey = mediaKey({ media: [rendered.media] });
      const details = { ...(row.details ?? {}), resultMediaKey };
      await deps.db.transaction(async (tx) => {
        await processedMediaRepository.insertMany(tx, [
          {
            tenantId,
            postId,
            kind: "slideshow",
            originalFileUniqueId: `album-${row.mediaKey}`,
            settingsHash: "",
            mediaType: "video",
            processedFileId: rendered.media.fileId,
            processedFileUniqueId: rendered.media.fileUniqueId,
            width: rendered.width,
            height: rendered.height,
            durationSec: rendered.media.duration ?? null,
            sizeBytes: rendered.sizeBytes,
          },
        ]);
        await mediaJobsRepository.markDone(tx, tenantId, postId, "slideshow", details);
      });

      const durationMs = Date.now() - started;
      log.info(
        {
          photos: photos.length,
          durationSec: rendered.durationSec,
          width: rendered.width,
          height: rendered.height,
          durationMs,
        },
        "slideshow job completed",
      );
      const seconds = Math.round(rendered.durationSec * 10) / 10;
      const buttons: InlineKeyboardButton[][] = [
        [
          {
            text: await userText(view.editorTelegramUserId, "media-btn-slideshow-undo"),
            callback_data: encodeCallbackData("md", view.number, "su"),
          },
        ],
      ];
      await deps.notifyUser({
        tenantId,
        botId: view.botId,
        telegramUserId: view.editorTelegramUserId,
        key: "media-slideshow-done",
        params: { postNo: view.number, seconds },
        buttons,
      });
      return {
        photos: photos.length,
        durationSec: rendered.durationSec,
        width: rendered.width,
        height: rendered.height,
      };
    } catch (error) {
      if (error instanceof DelayedError) throw error;
      const code = errorCode(error);
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (TERMINAL.has(code) || lastAttempt) {
        const level = lastAttempt && !TERMINAL.has(code) ? "error" : "warn";
        log[level](
          { code, attempt: job.attemptsMade + 1, ...(level === "error" ? { err: error } : {}) },
          level === "error" ? "slideshow job crashed" : "slideshow job failed",
        );
        return finishFailure(view, code, code !== "editor_chat_unavailable");
      }
      throw error;
    }
  }

  return {
    queue: "media",
    name: SLIDESHOW_JOB,
    handle: (job, token) => handle(job as Job<SlideshowJobData>, token),
  };
}
