import { access, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

import { DelayedError, type Job } from "bullmq";
import { GrammyError } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  downloadTelegramFile,
  MediaError,
  withTempDir,
  type MediaFileLimits,
} from "../../../infrastructure/media/index.js";
import {
  deferJob,
  type BotRateLimiter,
  type JobRegistration,
} from "../../../infrastructure/queue/index.js";
import { encodeCallbackData } from "../../../shared/index.js";
import type { BotApiProvider, ChannelsModule } from "../../channels/index.js";
import type { PostsModule } from "../../posts/index.js";
import type { TemplatesModule } from "../../templates/index.js";
import { watermarkSettingsHash, type WatermarkSettings } from "../../templates/index.js";
import { itemsNeedingWatermark } from "../models/media-plan.js";
import { mediaJobsRepository } from "../repositories/media-jobs-repository.js";
import {
  processedMediaRepository,
  type ProcessedMediaInsert,
} from "../repositories/processed-media-repository.js";
import { renderWatermarkMedia, stampPreviewImage } from "../services/watermark-renderer.js";
import {
  uploadProcessedMedia,
  UploadRateLimited,
  type PreparedMediaFile,
} from "../services/media-uploader.js";

export const WATERMARK_JOB = "watermark";
export interface WatermarkJobData {
  readonly tenantId: string;
  readonly postId: string;
}

export interface WatermarkJobDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: { readonly mediaDir: string };
  readonly fileLimits: MediaFileLimits;
  readonly rateLimiter: BotRateLimiter;
  readonly getBotApi: BotApiProvider;
  readonly posts: PostsModule;
  readonly templates: TemplatesModule;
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
  "watermark_image_wrong_bot",
  "editor_chat_unavailable",
]);

function errorCode(error: unknown): string {
  if (error instanceof GrammyError && error.error_code === 403) return "editor_chat_unavailable";
  return error instanceof MediaError ? error.code : "processing_failed";
}

export function createWatermarkJob(deps: WatermarkJobDeps): JobRegistration {
  async function userText(userId: number, key: string, params?: Record<string, string | number>) {
    if (!deps.i18n) return key;
    const locale = deps.getUserLocale ? await deps.getUserLocale(userId) : deps.i18n.defaultLocale;
    return deps.i18n.t(locale, key, params);
  }

  async function handle(job: Job<WatermarkJobData>, token: string | undefined) {
    const { tenantId, postId } = job.data;
    let log = childLogger(deps.logger, { tenantId, postId, jobId: job.id ?? "" });
    const row = await mediaJobsRepository.get(deps.db, tenantId, postId, "watermark");
    if (!row || (row.status !== "queued" && row.status !== "processing")) return { skipped: true };
    await mediaJobsRepository.markProcessing(deps.db, tenantId, postId, "watermark");
    const view = await deps.posts.getPostView(tenantId, postId);
    if (!view || (view.status !== "draft" && view.status !== "scheduled")) {
      await mediaJobsRepository.cancelForPost(deps.db, tenantId, postId);
      return { skipped: true };
    }
    log = childLogger(log, { botId: view.botId, channelId: view.channelId });

    async function finishFailure(code: string, notify: boolean) {
      await mediaJobsRepository.markFailed(deps.db, tenantId, postId, "watermark", code);
      if (notify) {
        const reason = await userText(view!.editorTelegramUserId, `media-error-${code}`);
        const buttons: InlineKeyboardButton[][] = [
          [
            {
              text: await userText(view!.editorTelegramUserId, "media-btn-retry"),
              callback_data: encodeCallbackData("md", view!.number, "r"),
            },
            {
              text: await userText(view!.editorTelegramUserId, "media-btn-skip"),
              callback_data: encodeCallbackData("md", view!.number, "s"),
            },
          ],
        ];
        await deps.notifyUser({
          tenantId,
          botId: view!.botId,
          telegramUserId: view!.editorTelegramUserId,
          key: "media-watermark-failed",
          params: { postNo: view!.number, reason },
          buttons,
        });
      }
      await deps.posts.wakePublish(tenantId, postId);
      return { failed: true, code };
    }

    try {
      if (!view.channelId) return finishFailure("processing_failed", true);
      const settings = await deps.templates.services.watermarks.getWatermark(
        tenantId,
        view.channelId,
        view.profile,
      );
      if (!settings) {
        await mediaJobsRepository.markSkipped(deps.db, tenantId, postId, "watermark");
        await deps.posts.wakePublish(tenantId, postId);
        return { skipped: true };
      }
      if (settings.kind === "image" && settings.imageBotId !== view.botId) {
        return finishFailure("watermark_image_wrong_bot", true);
      }
      const settingsHash = watermarkSettingsHash(settings);
      const bot = await deps.getBotApi(view.botId);
      if (!bot) throw new MediaError("download_failed");
      let imagePath: string | null = null;
      if (settings.kind === "image") {
        const dir = join(deps.config.mediaDir, "watermarks");
        await mkdir(dir, { recursive: true });
        imagePath = join(dir, `${settingsHash}.png`);
        const cached = await access(imagePath).then(
          () => true,
          () => false,
        );
        if (!cached) {
          await downloadTelegramFile(bot.api, settings.imageFileId ?? "", imagePath, {
            maxBytes: Math.min(deps.fileLimits.downloadMaxBytes, 5 * 1024 * 1024),
            logger: log,
          });
        }
      }

      const already = await processedMediaRepository.listForPost(
        deps.db,
        tenantId,
        postId,
        "watermark",
        settingsHash,
      );
      const needing = itemsNeedingWatermark(
        view.content,
        new Set(already.map((item) => item.originalFileUniqueId)),
      );
      const started = Date.now();
      log.info({ items: needing.length }, "watermark job started");
      const result = await withTempDir(
        deps.config.mediaDir,
        `wm-${postId}`,
        async (dir) => {
          const prepared: PreparedMediaFile[] = [];
          let firstPhoto: string | null = null;
          for (const [index, item] of needing.entries()) {
            if (item.type !== "photo" && item.type !== "video" && item.type !== "animation")
              continue;
            const inputPath = join(dir, `in-${index}`);
            await downloadTelegramFile(bot.api, item.fileId, inputPath, {
              maxBytes: deps.fileLimits.downloadMaxBytes,
              knownSizeBytes: item.sizeBytes,
              logger: log,
            });
            const rendered = await renderWatermarkMedia({
              inputPath,
              outputDir: dir,
              index,
              mediaType: item.type,
              settings: settings as WatermarkSettings,
              watermarkImagePath: imagePath,
              limits: deps.fileLimits,
              logger: log,
            });
            if (item.type === "photo" && firstPhoto === null) firstPhoto = rendered.path;
            prepared.push({ ...rendered, originalFileUniqueId: item.fileUniqueId });
            log.debug(
              {
                mediaType: item.type,
                width: rendered.width,
                height: rendered.height,
                durationMs: Date.now() - started,
              },
              "media item processed",
            );
          }
          const caption = await userText(view.editorTelegramUserId, "media-watermark-caption", {
            postNo: view.number,
          });
          let uploaded;
          try {
            uploaded = await uploadProcessedMedia({
              api: bot.api,
              botId: view.botId,
              editorTelegramUserId: view.editorTelegramUserId,
              caption,
              items: prepared,
              rateLimiter: deps.rateLimiter,
              logger: log,
            });
          } catch (error) {
            if (error instanceof UploadRateLimited) return deferJob(job, token, error.waitMs);
            throw error;
          }
          const rows: ProcessedMediaInsert[] = uploaded.map((item) => ({
            tenantId,
            postId,
            kind: "watermark",
            originalFileUniqueId: item.originalFileUniqueId,
            settingsHash,
            mediaType: item.mediaType,
            processedFileId: item.processedFileId,
            processedFileUniqueId: item.processedFileUniqueId,
            width: item.width,
            height: item.height,
            durationSec: item.durationSec,
            sizeBytes: item.sizeBytes,
          }));
          await deps.db.transaction(async (tx) => {
            await processedMediaRepository.insertMany(tx, rows);
            await mediaJobsRepository.markDone(tx, tenantId, postId, "watermark");
          });
          const preview = join(deps.config.mediaDir, "previews", `${postId}.jpg`);
          if (
            firstPhoto &&
            (await access(preview).then(
              () => true,
              () => false,
            ))
          ) {
            const tmp = `${preview}.tmp.jpg`;
            await stampPreviewImage(preview, tmp, settings, imagePath);
            await rename(tmp, preview);
          }
          return { items: uploaded.length };
        },
        log,
      );
      log.info(
        { items: result.items, durationMs: Date.now() - started },
        "watermark job completed",
      );
      await deps.posts.wakePublish(tenantId, postId);
      return result;
    } catch (error) {
      if (error instanceof DelayedError) throw error;
      const code = errorCode(error);
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (TERMINAL.has(code) || lastAttempt) {
        const level = lastAttempt && !TERMINAL.has(code) ? "error" : "warn";
        log[level](
          { code, attempt: job.attemptsMade + 1, ...(level === "error" ? { err: error } : {}) },
          level === "error" ? "watermark job crashed" : "watermark job failed",
        );
        return finishFailure(code, code !== "editor_chat_unavailable");
      }
      throw error;
    }
  }

  return {
    queue: "media",
    name: WATERMARK_JOB,
    handle: (job, token) => handle(job as Job<WatermarkJobData>, token),
  };
}
