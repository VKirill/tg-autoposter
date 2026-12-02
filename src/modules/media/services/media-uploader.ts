import { InputFile, type Api } from "grammy";

import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotRateLimiter } from "../../../infrastructure/queue/index.js";

export interface PreparedMediaFile {
  readonly originalFileUniqueId: string;
  readonly mediaType: "photo" | "video" | "animation";
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly durationSec: number | null;
  readonly sizeBytes: number;
}

export interface UploadedMediaFile extends PreparedMediaFile {
  readonly processedFileId: string;
  readonly processedFileUniqueId: string;
}

export class UploadRateLimited extends Error {
  constructor(readonly waitMs: number) {
    super("upload rate limited");
  }
}

export interface UploadMediaInput {
  readonly api: Api;
  readonly botId: string;
  readonly editorTelegramUserId: number;
  readonly caption: string;
  readonly items: readonly PreparedMediaFile[];
  readonly rateLimiter: BotRateLimiter;
  readonly logger: Logger;
}

type FileParts = { file_id: string; file_unique_id: string };

function partsOf(message: unknown, type: string): FileParts {
  const record = message as Record<string, unknown>;
  const value =
    type === "photo"
      ? Array.isArray(record.photo)
        ? record.photo.at(-1)
        : undefined
      : (record[type] ?? record.document);
  if (!value || typeof value !== "object")
    throw new Error(`uploaded ${type} message has no file id`);
  return value as FileParts;
}

async function uploadGroup(
  input: UploadMediaInput,
  items: readonly PreparedMediaFile[],
): Promise<UploadedMediaFile[]> {
  const media = items.map((item, index) => ({
    type: item.mediaType as "photo" | "video",
    media: new InputFile(item.path),
    ...(index === 0 ? { caption: input.caption } : {}),
  }));
  const messages = await input.api.sendMediaGroup(input.editorTelegramUserId, media, {
    disable_notification: true,
  });
  return items.map((item, index) => {
    const message = messages[index];
    const file = partsOf(message, item.mediaType);
    return {
      ...item,
      processedFileId: file.file_id,
      processedFileUniqueId: file.file_unique_id,
    };
  });
}

async function uploadOne(
  input: UploadMediaInput,
  item: PreparedMediaFile,
): Promise<UploadedMediaFile> {
  const file = new InputFile(item.path);
  const options = { caption: input.caption, disable_notification: true as const };
  const message =
    item.mediaType === "photo"
      ? await input.api.sendPhoto(input.editorTelegramUserId, file, options)
      : item.mediaType === "video"
        ? await input.api.sendVideo(input.editorTelegramUserId, file, options)
        : await input.api.sendAnimation(input.editorTelegramUserId, file, options);
  const parts = partsOf(message, item.mediaType);
  return { ...item, processedFileId: parts.file_id, processedFileUniqueId: parts.file_unique_id };
}

/** Uploads processed files to the editor's private chat only to obtain reusable file ids. */
export async function uploadProcessedMedia(input: UploadMediaInput): Promise<UploadedMediaFile[]> {
  const album =
    input.items.length >= 2 && input.items.every((item) => item.mediaType !== "animation");
  const calls = album ? 1 : input.items.length;
  const results: UploadedMediaFile[] = [];
  if (album) {
    const decision = await input.rateLimiter.acquire(
      input.botId,
      input.editorTelegramUserId,
      "private",
    );
    if (!decision.ok) throw new UploadRateLimited(decision.waitMs);
    return uploadGroup(input, input.items);
  }
  for (let index = 0; index < calls; index += 1) {
    const item = input.items[index];
    if (!item) continue;
    const decision = await input.rateLimiter.acquire(
      input.botId,
      input.editorTelegramUserId,
      "private",
    );
    if (!decision.ok) throw new UploadRateLimited(decision.waitMs);
    results.push(await uploadOne(input, item));
  }
  return results;
}
