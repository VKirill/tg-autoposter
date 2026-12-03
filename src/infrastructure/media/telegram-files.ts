import { GrammyError, type Api } from "grammy";

import type { Logger } from "../logger/index.js";
import {
  fetchTelegramFile,
  TelegramFileDownloadError,
  TelegramFileTooBigError,
} from "../telegram/file-download.js";
import { MediaError, type MediaErrorCode } from "./errors.js";

export interface MediaFileLimits {
  readonly mode: "cloud" | "local";
  readonly downloadMaxBytes: number;
  readonly uploadMaxBytes: number;
}

export interface DownloadTelegramFileOptions {
  readonly maxBytes: number;
  readonly knownSizeBytes?: number;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
}

const MIB = 1024 * 1024;
const CLOUD_DOWNLOAD_MAX_BYTES = 20 * MIB;
const LOCAL_FILE_MAX_BYTES = 2000 * MIB;
const DEFAULT_TIMEOUT_MS = 120_000;

export function mediaFileLimits(apiRoot: string): MediaFileLimits {
  if (new URL(apiRoot).hostname === "api.telegram.org") {
    return {
      mode: "cloud",
      downloadMaxBytes: CLOUD_DOWNLOAD_MAX_BYTES,
      uploadMaxBytes: 50 * MIB,
    };
  }
  return {
    mode: "local",
    downloadMaxBytes: LOCAL_FILE_MAX_BYTES,
    uploadMaxBytes: LOCAL_FILE_MAX_BYTES,
  };
}

function sizeLimitCode(maxBytes: number): MediaErrorCode {
  return maxBytes <= CLOUD_DOWNLOAD_MAX_BYTES ? "file_too_big_cloud" : "file_too_big";
}

function tooBigError(error: TelegramFileTooBigError, maxBytes: number): MediaError {
  const code = error.detection === "stream" ? "file_too_big" : sizeLimitCode(maxBytes);
  return new MediaError(code, error.fileSize === undefined ? {} : { sizeBytes: error.fileSize }, {
    cause: error,
  });
}

function downloadFailure(
  code: MediaErrorCode,
  details: Readonly<Record<string, number | string>> = {},
  cause?: unknown,
): MediaError {
  return cause === undefined
    ? new MediaError(code, details)
    : new MediaError(code, details, { cause });
}

function toMediaError(error: unknown, maxBytes: number): MediaError {
  if (error instanceof MediaError) return error;
  if (error instanceof TelegramFileTooBigError) return tooBigError(error, maxBytes);
  if (error instanceof GrammyError) {
    if (error.description.toLowerCase().includes("file is too big")) {
      return downloadFailure("file_too_big_cloud", {}, error);
    }
    return downloadFailure("download_failed", {}, error);
  }
  if (error instanceof TelegramFileDownloadError) {
    if (error.fsCode === "EACCES" || error.fsCode === "ENOENT") {
      return downloadFailure("local_file_unreadable", { fsCode: error.fsCode });
    }
    return downloadFailure(
      "download_failed",
      error.status === undefined ? {} : { status: error.status },
      error,
    );
  }
  return downloadFailure("download_failed", {}, error);
}

export async function downloadTelegramFile(
  api: Api,
  fileId: string,
  destPath: string,
  options: DownloadTelegramFileOptions,
): Promise<{ sizeBytes: number }> {
  const apiRoot = api.options?.apiRoot ?? "https://api.telegram.org";
  const mode = mediaFileLimits(apiRoot).mode;
  const startedAt = Date.now();
  try {
    const downloaded = await fetchTelegramFile(api, fileId, destPath, {
      maxBytes: options.maxBytes,
      apiRoot,
      ...(options.knownSizeBytes === undefined ? {} : { knownSizeBytes: options.knownSizeBytes }),
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
    options.logger?.debug(
      { sizeBytes: downloaded.bytes, mode, durationMs: Date.now() - startedAt },
      "telegram file downloaded",
    );
    return { sizeBytes: downloaded.bytes };
  } catch (error) {
    const failure = toMediaError(error, options.maxBytes);
    options.logger?.warn(
      {
        code: failure.code,
        ...(typeof failure.details.status === "number" ? { status: failure.details.status } : {}),
      },
      "telegram file download failed",
    );
    throw failure;
  }
}
