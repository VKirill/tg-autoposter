import { createWriteStream } from "node:fs";
import { copyFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import type { Api } from "grammy";

export type TelegramFileSizeDetection = "known" | "declared" | "stream";

/** Telegram said (or the streamed body proved) the file is above the download limit. */
export class TelegramFileTooBigError extends Error {
  readonly code = "file_too_big_cloud" as const;
  readonly fileSize: number | undefined;
  readonly detection: TelegramFileSizeDetection;

  constructor(fileSize?: number, detection: TelegramFileSizeDetection = "declared") {
    super("telegram file is too big");
    this.name = "TelegramFileTooBigError";
    this.fileSize = fileSize;
    this.detection = detection;
  }
}

/** Download failure without URLs or file paths (both can contain the bot token). */
export class TelegramFileDownloadError extends Error {
  readonly status: number | undefined;
  readonly fsCode: string | undefined;

  constructor(message: string, options: { status?: number; fsCode?: string } = {}) {
    super(message);
    this.name = "TelegramFileDownloadError";
    this.status = options.status;
    this.fsCode = options.fsCode;
  }
}

export interface FetchTelegramFileOptions {
  readonly maxBytes: number;
  readonly apiRoot: string;
  readonly knownSizeBytes?: number;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

function apiRootWithoutSlash(apiRoot: string): string {
  return apiRoot.replace(/\/+$/, "");
}

function errnoCode(error: unknown): string {
  return error !== null && typeof error === "object" && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : "unknown";
}

async function copyLocalFile(filePath: string, destination: string): Promise<{ bytes: number }> {
  try {
    await copyFile(filePath, destination);
  } catch (error) {
    throw new TelegramFileDownloadError("telegram local file unreadable", {
      fsCode: errnoCode(error),
    });
  }
  return { bytes: (await stat(destination)).size };
}

/**
 * Downloads a Telegram file into `destination` through a `<destination>.part`
 * file, so a crashed download never looks complete. The URL carries the bot
 * token and is never logged or put into errors.
 */
export async function fetchTelegramFile(
  api: Api,
  fileId: string,
  destination: string,
  options: FetchTelegramFileOptions,
): Promise<{ bytes: number }> {
  if (options.knownSizeBytes !== undefined && options.knownSizeBytes > options.maxBytes) {
    throw new TelegramFileTooBigError(options.knownSizeBytes, "known");
  }

  const file = await api.getFile(fileId);
  if (file.file_size !== undefined && file.file_size > options.maxBytes) {
    throw new TelegramFileTooBigError(file.file_size, "declared");
  }
  const filePath = file.file_path;
  if (!filePath) throw new TelegramFileDownloadError("telegram file path missing");

  if (path.isAbsolute(filePath)) return copyLocalFile(filePath, destination);

  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  ]);
  let response: Response;
  try {
    response = await fetch(
      `${apiRootWithoutSlash(options.apiRoot)}/file/bot${api.token}/${filePath}`,
      { signal },
    );
  } catch {
    throw new TelegramFileDownloadError("telegram file download failed");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new TelegramFileDownloadError("telegram file download failed", {
      status: response.status,
    });
  }
  if (!response.body) throw new TelegramFileDownloadError("telegram file download failed");

  const part = `${destination}.part`;
  let bytes = 0;
  const counting = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > options.maxBytes) {
        controller.abort();
        callback(new TelegramFileTooBigError(bytes, "stream"));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream),
      counting,
      createWriteStream(part),
    );
    await rename(part, destination);
    return { bytes };
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}
