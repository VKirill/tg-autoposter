import { createWriteStream } from "node:fs";
import { copyFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";

import type { Api } from "grammy";

/** Telegram said (or the streamed body proved) the file is above the cloud download limit. */
export class TelegramFileTooBigError extends Error {
  readonly code = "file_too_big_cloud" as const;
  readonly fileSize: number | undefined;

  constructor(fileSize?: number) {
    super("telegram file is too big");
    this.name = "TelegramFileTooBigError";
    this.fileSize = fileSize;
  }
}

export interface FetchTelegramFileOptions {
  readonly maxBytes: number;
  readonly apiRoot: string;
}

function apiRootWithoutSlash(apiRoot: string): string {
  return apiRoot.replace(/\/+$/, "");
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
  const file = await api.getFile(fileId);
  if (file.file_size !== undefined && file.file_size > options.maxBytes) {
    throw new TelegramFileTooBigError(file.file_size);
  }
  const filePath = file.file_path;
  if (!filePath) throw new Error("telegram file path missing");

  if (path.isAbsolute(filePath)) {
    await copyFile(filePath, destination);
    return { bytes: (await stat(destination)).size };
  }

  const part = `${destination}.part`;
  const controller = new AbortController();
  const response = await fetch(
    `${apiRootWithoutSlash(options.apiRoot)}/file/bot${api.token}/${filePath}`,
    { signal: controller.signal },
  );
  if (!response.ok) throw new Error(`telegram file download failed: http ${response.status}`);
  if (!response.body) throw new Error("telegram file download failed: empty body");

  const writer = createWriteStream(part);
  let bytes = 0;
  try {
    for await (const chunk of response.body) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > options.maxBytes) {
        controller.abort();
        throw new TelegramFileTooBigError(bytes);
      }
      if (!writer.write(buffer)) await once(writer, "drain");
    }
    writer.end();
    await once(writer, "finish");
    await rename(part, destination);
    return { bytes };
  } catch (error) {
    writer.destroy();
    await rm(part, { force: true });
    throw error;
  }
}
