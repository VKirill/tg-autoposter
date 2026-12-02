import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Api } from "grammy";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ensureMediaFixtures, type MediaFixtures } from "../../../test/support/media-fixtures.js";
import { startFakeBotApi, type FakeBotApi } from "../../../test/support/fake-bot-api.js";
import { createLogger } from "../logger/index.js";
import { MediaError } from "./errors.js";
import { downloadTelegramFile, mediaFileLimits } from "./telegram-files.js";

const logger = createLogger({ level: "silent", version: "test" });
const MIB = 1024 * 1024;

async function mediaError(promise: Promise<unknown>): Promise<MediaError> {
  const error = await promise.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(MediaError);
  return error as MediaError;
}

describe("mediaFileLimits", () => {
  it("uses cloud limits only for api.telegram.org", () => {
    expect(mediaFileLimits("https://api.telegram.org")).toEqual({
      mode: "cloud",
      downloadMaxBytes: 20 * MIB,
      uploadMaxBytes: 50 * MIB,
    });
    expect(mediaFileLimits("http://telegram-bot-api:8081").mode).toBe("local");
  });
});

describe("downloadTelegramFile", () => {
  let fake: FakeBotApi | null = null;
  let fixtures: MediaFixtures;

  beforeAll(async () => {
    fixtures = await ensureMediaFixtures();
  });

  afterEach(async () => {
    await fake?.close();
    fake = null;
  });

  async function setup() {
    fake = await startFakeBotApi();
    const bot = fake.addBot({ username: "media_bot" });
    return {
      fakeApi: fake,
      api: new Api(bot.token, { apiRoot: fake.url }),
    };
  }

  it("downloads a file and preserves its bytes", async () => {
    const { fakeApi, api } = await setup();
    const content = Buffer.alloc(10 * 1024, 67);
    fakeApi.addFile("small-file", { filePath: "photos/small.bin", content });
    const dir = await mkdtemp(join(tmpdir(), "tgap-media-download-"));
    const destination = join(dir, "small.bin");

    const result = await downloadTelegramFile(api, "small-file", destination, {
      maxBytes: 20 * MIB,
      logger,
    });

    expect(result).toEqual({ sizeBytes: content.length });
    expect(await readFile(destination)).toEqual(content);
    expect(fakeApi.fileDownloadCount()).toBe(1);
  });

  it("rejects a declared cloud-size overflow before downloading", async () => {
    const { fakeApi, api } = await setup();
    const content = Buffer.alloc(25 * MIB, 65);
    fakeApi.addFile("large-file", { filePath: "videos/large.bin", content });
    const downloads = fakeApi.fileDownloadCount();

    const error = await mediaError(
      downloadTelegramFile(api, "large-file", join(tmpdir(), "large.bin"), {
        maxBytes: 20 * MIB,
        logger,
      }),
    );

    expect(error.code).toBe("file_too_big_cloud");
    expect(fakeApi.fileDownloadCount()).toBe(downloads);
  });

  it("rejects a known size before calling getFile", async () => {
    const { fakeApi, api } = await setup();

    const error = await mediaError(
      downloadTelegramFile(api, "unknown-file", join(tmpdir(), "known.bin"), {
        maxBytes: 20 * MIB,
        knownSizeBytes: 21 * MIB,
        logger,
      }),
    );

    expect(error.code).toBe("file_too_big_cloud");
    expect(fakeApi.calls({ method: "getFile" })).toHaveLength(0);
  });

  it("maps Telegram's file-too-big answer to file_too_big_cloud", async () => {
    const { fakeApi, api } = await setup();
    fakeApi.injectError({
      method: "getFile",
      errorCode: 400,
      description: "Bad Request: file is too big",
    });

    const error = await mediaError(
      downloadTelegramFile(api, "huge-file", join(tmpdir(), "huge.bin"), {
        maxBytes: 2000 * MIB,
        logger,
      }),
    );

    expect(error.code).toBe("file_too_big_cloud");
  });

  it("copies an absolute Local Bot API path", async () => {
    const { fakeApi, api } = await setup();
    fakeApi.addFile("local-file", {
      filePath: fixtures.photo,
      content: Buffer.alloc(4, 65),
    });
    const dir = await mkdtemp(join(tmpdir(), "tgap-media-download-"));
    const destination = join(dir, "photo.jpg");

    const result = await downloadTelegramFile(api, "local-file", destination, {
      maxBytes: 2000 * MIB,
      logger,
    });

    expect(result.sizeBytes).toBe((await readFile(fixtures.photo)).length);
    expect(await readFile(destination)).toEqual(await readFile(fixtures.photo));
  });

  it("maps an unreadable absolute path to local_file_unreadable", async () => {
    const { fakeApi, api } = await setup();
    fakeApi.addFile("missing-local-file", {
      filePath: "/definitely/missing/tgap-file.bin",
      content: Buffer.alloc(4, 65),
    });

    const error = await mediaError(
      downloadTelegramFile(api, "missing-local-file", join(tmpdir(), "missing.bin"), {
        maxBytes: 2000 * MIB,
        logger,
      }),
    );

    expect(error.code).toBe("local_file_unreadable");
  });

  it("aborts a stream that grows past maxBytes", async () => {
    const { fakeApi, api } = await setup();
    const maxBytes = 128;
    fakeApi.addFile("streamed-file", {
      filePath: "photos/streamed.bin",
      content: Buffer.alloc(maxBytes + 32, 66),
      fileSize: maxBytes,
    });
    const dir = await mkdtemp(join(tmpdir(), "tgap-media-download-"));
    const destination = join(dir, "streamed.bin");

    const error = await mediaError(
      downloadTelegramFile(api, "streamed-file", destination, {
        maxBytes,
        logger,
      }),
    );

    expect(error.code).toBe("file_too_big");
    expect(fakeApi.fileDownloadCount()).toBe(1);
    await expect(readFile(`${destination}.part`)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
