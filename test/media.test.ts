import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Job, Worker } from "bullmq";
import { and, eq } from "drizzle-orm";
import type { Message, Update, User } from "grammy/types";
import { DateTime } from "luxon";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger } from "../src/infrastructure/logger/index.js";
import { mediaFileLimits, probe } from "../src/infrastructure/media/index.js";
import { QUEUE_NAMES } from "../src/infrastructure/queue/index.js";
import { mediaJobs, processedMedia } from "../src/modules/media/schema.js";
import type { PostRow } from "../src/modules/posts/schema.js";
import type { WatermarkValue } from "../src/modules/templates/index.js";
import { createManualClock, type ManualClock } from "../src/shared/index.js";
import { captureLogs, type CapturedLogs } from "./setup/services.js";
import { deliver, pressButton } from "./support/channel-fixtures.js";
import { ensureMediaFixtures, type MediaFixtures } from "./support/media-fixtures.js";
import {
  createPostingFixture,
  latestPost,
  noteById,
  postById,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_900_000_001, languageCode: "ru" });
const OWNER = tgUser({ id: 9_900_000_002, languageCode: "ru", username: "owner" });
const CLOUD_LIMITS = mediaFileLimits("https://api.telegram.org");

let fixtures: MediaFixtures;
let i18n: I18n;
let lines: string[] = [];
let logger: CapturedLogs;
let clock: ManualClock;
let fx: PostingFixture | null = null;
let updateId = 12_000_000;
let messageId = 120_000;
let mediaId = 0;
let probeFileId = 0;

type MediaKind = "photo" | "video" | "animation";
type QueueKind = "media" | "publish";

function fixture(): PostingFixture {
  if (!fx) throw new Error("posting fixture is not running");
  return fx;
}

function ru(key: string, params?: Record<string, string | number>): string {
  return i18n.t("ru", key, params);
}

function queueHandle(kind: QueueKind) {
  const posting = fixture().posting;
  return kind === "media"
    ? { queue: posting.media, events: posting.mediaEvents }
    : { queue: posting.publish, events: posting.publishEvents };
}

function bullWorker(kind: QueueKind): Worker {
  const queueName = kind === "media" ? QUEUE_NAMES.media : QUEUE_NAMES.publish;
  const handle = fixture().posting.worker.workers.find((worker) => worker.queue === queueName);
  const worker = (handle as unknown as { worker?: Worker } | undefined)?.worker;
  if (!worker) throw new Error(`${kind} worker is not available`);
  return worker;
}

async function pauseWorkers(): Promise<void> {
  await Promise.all([bullWorker("media").pause(), bullWorker("publish").pause()]);
}

async function resumeWorkers(): Promise<void> {
  await Promise.all([bullWorker("media").resume(), bullWorker("publish").resume()]);
}

/** Runs one queued job while the other queue workers stay paused. */
async function runControlledJob(
  kind: QueueKind,
  jobId: string,
  timeoutMs = 30_000,
): Promise<unknown> {
  const { queue, events } = queueHandle(kind);
  const job = (await queue.getJob(jobId)) as Job | undefined;
  if (!job) throw new Error(`job ${jobId} not found in ${queue.name}`);
  if ((await job.getState()) === "delayed") await job.promote();
  const worker = bullWorker(kind);
  await worker.resume();
  try {
    return await job.waitUntilFinished(events, timeoutMs);
  } finally {
    await worker.pause();
  }
}

const runWatermarkJob = (postId: string, timeoutMs = 30_000) =>
  runControlledJob("media", `watermark-${postId}`, timeoutMs);
const runSlideshowJob = (postId: string, timeoutMs = 60_000) =>
  runControlledJob("media", `slideshow-${postId}`, timeoutMs);
const runPublish = (postId: string, timeoutMs = 30_000) =>
  runControlledJob("publish", `publish-${postId}`, timeoutMs);

function privateMediaUpdate(
  from: User,
  input: {
    type: MediaKind;
    fileId: string;
    fileUniqueId: string;
    width: number;
    height: number;
    caption?: string;
    mediaGroupId?: string;
    duration?: number;
    fileSize?: number;
  },
): Update {
  updateId += 1;
  messageId += 1;
  const file = {
    file_id: input.fileId,
    file_unique_id: input.fileUniqueId,
    width: input.width,
    height: input.height,
    ...(input.duration !== undefined ? { duration: input.duration } : {}),
    ...(input.type !== "photo" ? { mime_type: "video/mp4" } : {}),
    ...(input.fileSize !== undefined ? { file_size: input.fileSize } : {}),
  };
  const media =
    input.type === "photo"
      ? {
          photo: [
            {
              ...file,
              file_id: `${input.fileId}-small`,
              file_unique_id: `${input.fileUniqueId}-s`,
            },
            file,
          ],
        }
      : { [input.type]: file };
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: from.id, type: "private", first_name: from.first_name },
      from,
      ...media,
      ...(input.caption !== undefined ? { caption: input.caption } : {}),
      ...(input.mediaGroupId ? { media_group_id: input.mediaGroupId } : {}),
    } as unknown as Message,
  } as Update;
}

function nextMedia(type: MediaKind, fixtureWidth = 640, fixtureHeight = 480) {
  mediaId += 1;
  return {
    type,
    fileId: `src-${type}-${mediaId}`,
    fileUniqueId: `srcu-${type}-${mediaId}`,
    width: fixtureWidth,
    height: fixtureHeight,
  };
}

async function registerDownload(fileId: string, fixturePath: string, fileSize?: number) {
  const content = await readFile(fixturePath);
  fixture().fake.addFile(fileId, {
    filePath: `media/${fileId}`,
    content,
    ...(fileSize === undefined ? {} : { fileSize }),
  });
  return content;
}

function textWatermark(): WatermarkValue {
  return {
    kind: "text",
    text: "@main",
    position: "bottom-right",
    opacityPercent: 60,
    scalePercent: 25,
  };
}

async function useTextWatermark(): Promise<void> {
  const f = fixture();
  await f.templates.setTemplate(f.channel.id, "regular", { watermark: textWatermark() });
}

async function useImageWatermark(): Promise<void> {
  const f = fixture();
  const content = await readFile(fixtures.watermarkPng);
  f.fake.addFile("wm-image", { filePath: "media/wm-image.png", content });
  await f.templates.setTemplate(f.channel.id, "regular", {
    watermark: {
      kind: "image",
      imageFileId: "wm-image",
      imageFileUniqueId: "wm-image-u",
      imageBotId: f.channel.botId,
      position: "bottom-right",
      opacityPercent: 80,
      scalePercent: 25,
    },
  });
}

async function mediaJobRow(postId: string, kind: "watermark" | "slideshow" = "watermark") {
  const [row] = await fixture()
    .db()
    .select()
    .from(mediaJobs)
    .where(and(eq(mediaJobs.postId, postId), eq(mediaJobs.kind, kind)));
  return row ?? null;
}

async function processedRows(postId: string, kind: "watermark" | "slideshow" = "watermark") {
  return fixture()
    .db()
    .select()
    .from(processedMedia)
    .where(and(eq(processedMedia.postId, postId), eq(processedMedia.kind, kind)));
}

function callsToOwner(method: string) {
  const f = fixture();
  return f.fake
    .calls({ botId: f.bot.id, method })
    .filter((call) => Number(call.params.chat_id) === OWNER.id);
}

function callsToChannel(method?: string) {
  const f = fixture();
  return f.fake
    .calls({ botId: f.bot.id })
    .filter(
      (call) =>
        Number(call.params.chat_id) === f.channel.telegramChatId &&
        (method === undefined || call.method === method),
    );
}

async function createSingleMediaPost(input: {
  type: MediaKind;
  fixturePath: string;
  width: number;
  height: number;
  duration?: number;
  caption?: string;
  declaredFileSize?: number;
  register?: boolean;
}): Promise<{ post: PostRow; fileId: string; fileUniqueId: string; inputBytes: Buffer }> {
  const media = nextMedia(input.type, input.width, input.height);
  const post = await fixture().draftFrom(
    OWNER,
    privateMediaUpdate(OWNER, {
      ...media,
      ...(input.duration !== undefined ? { duration: input.duration } : {}),
      ...(input.caption !== undefined ? { caption: input.caption } : {}),
    }),
  );
  const inputBytes =
    input.register === false
      ? await readFile(input.fixturePath)
      : await registerDownload(media.fileId, input.fixturePath, input.declaredFileSize);
  return { post, fileId: media.fileId, fileUniqueId: media.fileUniqueId, inputBytes };
}

async function publishRequested(post: PostRow): Promise<void> {
  await pressButton(fixture().env, fixture().bot, OWNER, `p|${post.number}|nowok`);
}

async function probeUploadedVideo(bytes: Buffer) {
  probeFileId += 1;
  const file = path.join(fixture().mediaDir, `uploaded-${probeFileId}.mp4`);
  await writeFile(file, bytes);
  return probe(file, { logger });
}

function moovBeforeMdat(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 64 * 1024);
  const moov = head.indexOf(Buffer.from("moov"));
  const mdat = head.indexOf(Buffer.from("mdat"));
  return moov !== -1 && mdat !== -1 && moov < mdat;
}

async function setup(options: { localLimits?: boolean } = {}): Promise<void> {
  clock = createManualClock(Date.now());
  fx = await createPostingFixture({
    logger,
    clock,
    owner: OWNER,
    adminId: ADMIN.id,
    ...(options.localLimits ? {} : { overrides: { mediaFileLimits: CLOUD_LIMITS } }),
  });
  await pauseWorkers();
}

async function albumDraft(
  parts: readonly { type: "photo" | "video"; fixturePath: string; width: number; height: number }[],
  caption?: string,
): Promise<PostRow> {
  const f = fixture();
  const before = (await latestPost(f.db()))?.number ?? 0;
  const group = `media-group-${mediaId + 1}`;
  const registered: { fileId: string; fileUniqueId: string }[] = [];
  for (const [index, part] of parts.entries()) {
    const media = nextMedia(part.type, part.width, part.height);
    registered.push(media);
    await registerDownload(media.fileId, part.fixturePath);
    await deliver(
      f.env,
      f.bot,
      privateMediaUpdate(OWNER, {
        ...media,
        mediaGroupId: group,
        ...(index === 0 && caption !== undefined ? { caption } : {}),
        ...(part.type === "video" ? { duration: 2 } : {}),
      }),
    );
  }
  const post = await waitFor(async () => {
    const latest = await latestPost(f.db());
    return latest && latest.number > before ? latest : null;
  });
  const note = await noteById(f.db(), post.noteId ?? "");
  expect(note.content.media.map((item) => item.fileId)).toEqual(registered.map((r) => r.fileId));
  return post;
}

function tomorrow(): string {
  return DateTime.fromMillis(clock.nowMs(), { zone: fixture().channel.timezone })
    .plus({ days: 1 })
    .toFormat("yyyyLLdd");
}

async function scheduleTomorrow(post: PostRow, time = "1100"): Promise<void> {
  const f = fixture();
  await pressButton(f.env, f.bot, OWNER, `p|${post.number}|sch`);
  await pressButton(f.env, f.bot, OWNER, `p|${post.number}|d.${tomorrow()}`);
  await pressButton(f.env, f.bot, OWNER, `p|${post.number}|t.${tomorrow()}.${time}`);
}

beforeAll(async () => {
  fixtures = await ensureMediaFixtures();
  i18n = await createI18n({
    localesDir: LOCALES_DIR,
    defaultLocale: "ru",
    logger: createLogger({ level: "silent", version: "test" }),
  });
});

beforeEach(async () => {
  lines = [];
  logger = captureLogs(lines);
  await setup();
});

afterEach(async () => {
  const current = fx;
  if (current) {
    try {
      await resumeWorkers();
    } finally {
      fx = null;
      await current.close();
    }
    const leaked = lines.filter(
      (line) =>
        line.includes("/file/bot") ||
        line.includes(current.bot.token) ||
        line.includes(current.env.primary.token),
    );
    expect(leaked).toEqual([]);
  }
});

afterAll(() => {
  lines = [];
});

describe("media processing integration", () => {
  it("1. watermarks a photo with text and publishes the processed file id", async () => {
    await useTextWatermark();
    const input = await createSingleMediaPost({
      type: "photo",
      fixturePath: fixtures.photo,
      width: 640,
      height: 480,
      caption: "photo caption",
    });
    await publishRequested(input.post);

    expect((await mediaJobRow(input.post.id))?.status).toBe("queued");
    await runWatermarkJob(input.post.id);

    const upload = callsToOwner("sendPhoto").at(-1);
    expect(upload?.files).toHaveLength(1);
    const uploadedBytes = upload?.files?.[0]?.bytes;
    expect(uploadedBytes).toBeDefined();
    expect(uploadedBytes).not.toEqual(input.inputBytes);
    const metadata = await sharp(uploadedBytes ?? Buffer.alloc(0)).metadata();
    expect([metadata.width, metadata.height]).toEqual([640, 480]);

    const rows = await processedRows(input.post.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      originalFileUniqueId: input.fileUniqueId,
      mediaType: "photo",
      processedFileId: "up-1",
      width: 640,
      height: 480,
    });

    const result = (await runPublish(input.post.id)) as { status: string };
    expect(result.status).toBe("published");
    const sent = callsToChannel("sendPhoto").at(-1);
    expect(sent?.params.photo).toBe("up-1");
    expect(sent?.params.photo).not.toBe(input.fileId);
  });

  it("2. keeps odd photo dimensions with an image watermark", async () => {
    await useImageWatermark();
    const input = await createSingleMediaPost({
      type: "photo",
      fixturePath: fixtures.photoOdd,
      width: 641,
      height: 481,
    });
    await publishRequested(input.post);
    await runWatermarkJob(input.post.id);

    const upload = callsToOwner("sendPhoto").at(-1);
    const uploadedBytes = upload?.files?.[0]?.bytes;
    expect(uploadedBytes).toBeDefined();
    expect(uploadedBytes).not.toEqual(input.inputBytes);
    const metadata = await sharp(uploadedBytes ?? Buffer.alloc(0)).metadata();
    expect([metadata.width, metadata.height]).toEqual([641, 481]);
    const [row] = await processedRows(input.post.id);
    expect(row).toMatchObject({ width: 641, height: 481 });
  });

  it(
    "3. watermarks a video as playable faststart mp4 with copied audio",
    { timeout: 60_000 },
    async () => {
      await useTextWatermark();
      await createSingleMediaPost({
        type: "video",
        fixturePath: fixtures.video,
        width: 320,
        height: 240,
        duration: 2,
      });
      const post = (await latestPost(fixture().db())) as PostRow;
      await publishRequested(post);
      await runWatermarkJob(post.id, 60_000);

      const upload = callsToOwner("sendVideo").at(-1);
      expect(upload?.files).toHaveLength(1);
      const uploadedBytes = upload?.files?.[0]?.bytes ?? Buffer.alloc(0);
      expect(uploadedBytes.length).toBeGreaterThan(0);
      const rendered = await probeUploadedVideo(uploadedBytes);
      expect(rendered.video?.codec).toBe("h264");
      expect(rendered.audio?.codec).toBe("aac");
      expect(rendered.durationSec).not.toBeNull();
      expect(Math.abs((rendered.durationSec ?? 0) - 2)).toBeLessThanOrEqual(0.15);
      expect(moovBeforeMdat(uploadedBytes)).toBe(true);
    },
  );

  it(
    "4. uploads a mixed album once and publishes processed ids in the original order",
    { timeout: 60_000 },
    async () => {
      await useTextWatermark();
      const post = await albumDraft(
        [
          { type: "photo", fixturePath: fixtures.photo, width: 640, height: 480 },
          { type: "photo", fixturePath: fixtures.photoOdd, width: 641, height: 481 },
          { type: "video", fixturePath: fixtures.video, width: 320, height: 240 },
        ],
        "album caption",
      );
      await publishRequested(post);
      await runWatermarkJob(post.id, 60_000);

      const uploads = callsToOwner("sendMediaGroup").filter((call) => call.files?.length);
      expect(uploads).toHaveLength(1);
      expect(uploads[0]?.files).toHaveLength(3);
      expect(callsToOwner("sendPhoto").filter((call) => call.files?.length)).toHaveLength(0);
      expect(callsToOwner("sendVideo").filter((call) => call.files?.length)).toHaveLength(0);

      const rows = await processedRows(post.id);
      expect(rows).toHaveLength(3);
      const note = await noteById(fixture().db(), post.noteId ?? "");
      const expectedIds = note.content.media.map((item) => {
        const row = rows.find((candidate) => candidate.originalFileUniqueId === item.fileUniqueId);
        expect(row).toBeDefined();
        return row?.processedFileId;
      });

      const result = (await runPublish(post.id, 60_000)) as { status: string };
      expect(result.status).toBe("published");
      const sent = callsToChannel("sendMediaGroup").at(-1);
      const media = sent?.params.media as { media?: unknown }[] | undefined;
      expect(media?.map((item) => item.media)).toEqual(expectedIds);
    },
  );

  it("5. watermarks an animation without adding an audio stream", { timeout: 60_000 }, async () => {
    await useTextWatermark();
    const input = await createSingleMediaPost({
      type: "animation",
      fixturePath: fixtures.animation,
      width: 320,
      height: 240,
      duration: 1,
    });
    await publishRequested(input.post);
    await runWatermarkJob(input.post.id, 60_000);

    const upload = callsToOwner("sendAnimation").at(-1);
    expect(upload?.files).toHaveLength(1);
    const rendered = await probeUploadedVideo(upload?.files?.[0]?.bytes ?? Buffer.alloc(0));
    expect(rendered.video?.codec).toBe("h264");
    expect(rendered.audio).toBeNull();

    const rows = await processedRows(input.post.id);
    expect(rows).toHaveLength(1);
    const result = (await runPublish(input.post.id, 60_000)) as { status: string };
    expect(result.status).toBe("published");
    expect(callsToChannel("sendAnimation").at(-1)?.params.animation).toBe(rows[0]?.processedFileId);
  });

  async function tooBigFailure() {
    await useTextWatermark();
    const input = await createSingleMediaPost({
      type: "photo",
      fixturePath: fixtures.photo,
      width: 640,
      height: 480,
      declaredFileSize: 25 * 1024 * 1024,
    });
    await publishRequested(input.post);
    const mediaResult = (await runWatermarkJob(input.post.id)) as { failed: boolean; code: string };
    expect(mediaResult).toMatchObject({ failed: true, code: "file_too_big_cloud" });
    const row = await mediaJobRow(input.post.id);
    expect(row).toMatchObject({ status: "failed", errorCode: "file_too_big_cloud" });
    return input;
  }

  it("6. fails a cloud oversize download, notifies the editor and blocks publishing", async () => {
    const input = await tooBigFailure();

    const reason = ru("media-error-file_too_big_cloud");
    const expected = ru("media-watermark-failed", { postNo: input.post.number, reason });
    const notice = fixture()
      .fake.calls({ botId: fixture().bot.id, method: "sendMessage" })
      .find((call) => Number(call.params.chat_id) === OWNER.id && call.params.text === expected);
    expect(notice).toBeDefined();
    const buttons = (
      (notice?.params.reply_markup as { inline_keyboard?: { callback_data?: string }[][] })
        ?.inline_keyboard ?? []
    )
      .flat()
      .map((button) => button.callback_data);
    expect(buttons).toEqual([`md|${input.post.number}|r`, `md|${input.post.number}|s`]);

    const result = (await runPublish(input.post.id)) as { status: string; code: string };
    expect(result).toEqual({ status: "failed", code: "media_file_too_big_cloud" });
    expect(callsToChannel().filter((call) => call.method.startsWith("send"))).toHaveLength(0);
    const failed = await postById(fixture().db(), input.post.id);
    expect(failed.status).toBe("failed");
    expect(failed.lastErrorCode).toBe("media_file_too_big_cloud");
  });

  it("7. skip publishes the original file id after a watermark failure", async () => {
    const input = await tooBigFailure();
    const first = (await runPublish(input.post.id)) as { status: string; code: string };
    expect(first).toEqual({ status: "failed", code: "media_file_too_big_cloud" });

    await pressButton(fixture().env, fixture().bot, OWNER, `md|${input.post.number}|s`);
    const answer = fixture()
      .fake.calls({ botId: fixture().bot.id, method: "answerCallbackQuery" })
      .at(-1);
    expect(answer?.params.text).toBe(ru("media-watermark-skipped", { postNo: input.post.number }));
    expect((await mediaJobRow(input.post.id))?.status).toBe("skipped");

    await publishRequested(input.post);
    const result = (await runPublish(input.post.id)) as { status: string };
    expect(result.status).toBe("published");
    expect(callsToChannel("sendPhoto").at(-1)?.params.photo).toBe(input.fileId);
  });

  it("8. publish waits for a queued media job and times out at ten gate waits", async () => {
    await useTextWatermark();
    const input = await createSingleMediaPost({
      type: "photo",
      fixturePath: fixtures.photo,
      width: 640,
      height: 480,
    });
    await publishRequested(input.post);

    const worker = bullWorker("publish");
    await worker.resume();
    try {
      const deferred = await waitFor(async () => {
        const job = (await fixture().posting.publish.getJob(`publish-${input.post.id}`)) as
          Job | undefined;
        return job?.data.gateWaits === 1 ? job : null;
      }, 5_000);
      expect(await deferred.getState()).toBe("delayed");
      expect(deferred.delay).toBeGreaterThan(59_000);
      expect(deferred.delay).toBeLessThanOrEqual(60_000);

      await deferred.updateData({ ...deferred.data, gateWaits: 10 });
    } finally {
      await worker.pause();
    }

    const result = (await runPublish(input.post.id)) as { status: string; code: string };
    expect(result).toEqual({ status: "failed", code: "publish_gate_timeout" });
    expect((await postById(fixture().db(), input.post.id)).lastErrorCode).toBe(
      "publish_gate_timeout",
    );
    expect(callsToChannel().filter((call) => call.method.startsWith("send"))).toHaveLength(0);
  });

  it("9. wakePublish keeps a future scheduled publish job delayed", async () => {
    await useTextWatermark();
    const input = await createSingleMediaPost({
      type: "photo",
      fixturePath: fixtures.photo,
      width: 640,
      height: 480,
    });
    await scheduleTomorrow(input.post);
    expect((await mediaJobRow(input.post.id))?.status).toBe("queued");

    await runWatermarkJob(input.post.id);
    const job = (await fixture().posting.publish.getJob(`publish-${input.post.id}`)) as
      Job | undefined;
    expect(job).toBeDefined();
    expect(await job?.getState()).toBe("delayed");
    expect(job?.delay ?? 0).toBeGreaterThan(60_000);
  });

  it(
    "10. slideshow turns three photos into one captioned video and undo restores them",
    { timeout: 60_000 },
    async () => {
      const post = await albumDraft(
        [
          { type: "photo", fixturePath: fixtures.photo, width: 640, height: 480 },
          { type: "photo", fixturePath: fixtures.photo, width: 640, height: 480 },
          { type: "photo", fixturePath: fixtures.photo, width: 640, height: 480 },
        ],
        "album caption",
      );
      const before = await noteById(fixture().db(), post.noteId ?? "");
      const originalUniqueIds = before.content.media.map((item) => item.fileUniqueId);

      await pressButton(fixture().env, fixture().bot, OWNER, `md|${post.number}|ss`);
      expect((await mediaJobRow(post.id, "slideshow"))?.status).toBe("queued");
      await runSlideshowJob(post.id, 60_000);

      const upload = callsToOwner("sendVideo")
        .filter((call) => call.files?.length)
        .at(-1);
      expect(upload?.files).toHaveLength(1);
      const bytes = upload?.files?.[0]?.bytes ?? Buffer.alloc(0);
      const rendered = await probeUploadedVideo(bytes);
      expect(rendered.durationSec).not.toBeNull();
      expect(Math.abs((rendered.durationSec ?? 0) - 8)).toBeLessThanOrEqual(0.2);
      expect([rendered.video?.width, rendered.video?.height]).toEqual([1080, 810]);
      expect(rendered.audio).toBeNull();

      const replaced = await noteById(fixture().db(), post.noteId ?? "");
      expect(replaced.content.media).toHaveLength(1);
      expect(replaced.content.media[0]).toMatchObject({ type: "video", width: 1080, height: 810 });
      expect(replaced.content.text).toBe("album caption");

      await pressButton(fixture().env, fixture().bot, OWNER, `md|${post.number}|su`);
      const answer = fixture()
        .fake.calls({ botId: fixture().bot.id, method: "answerCallbackQuery" })
        .at(-1);
      expect(answer?.params.text).toBe(ru("media-slideshow-undone"));
      const restoredPost = await postById(fixture().db(), post.id);
      const restored = await noteById(fixture().db(), restoredPost.noteId ?? "");
      expect(restored.content.media.map((item) => item.fileUniqueId)).toEqual(originalUniqueIds);
      expect(restored.content.text).toBe("album caption");
    },
  );

  it("11. refuses a slideshow for a mixed photo and video album", async () => {
    const post = await albumDraft([
      { type: "photo", fixturePath: fixtures.photo, width: 640, height: 480 },
      { type: "video", fixturePath: fixtures.video, width: 320, height: 240 },
    ]);

    await pressButton(fixture().env, fixture().bot, OWNER, `md|${post.number}|ss`);
    const answer = fixture()
      .fake.calls({ botId: fixture().bot.id, method: "answerCallbackQuery" })
      .at(-1);
    expect(answer?.params.text).toBe(ru("media-slideshow-not_photos"));
    expect(answer?.params.show_alert).toBe(true);
    expect(await mediaJobRow(post.id, "slideshow")).toBeNull();
    expect(await fixture().posting.media.getJob(`slideshow-${post.id}`)).toBeUndefined();
  });

  it("12. copies an absolute file path in Local Bot API mode", async () => {
    const current = fixture();
    await resumeWorkers();
    fx = null;
    await current.close();
    await setup({ localLimits: true });

    await useTextWatermark();
    const input = await createSingleMediaPost({
      type: "photo",
      fixturePath: fixtures.photo,
      width: 640,
      height: 480,
      register: false,
    });
    fixture().fake.addFile(input.fileId, { filePath: fixtures.photo });
    await publishRequested(input.post);
    await runWatermarkJob(input.post.id);

    expect(fixture().fake.fileDownloadCount()).toBe(0);
    const [row] = await processedRows(input.post.id);
    expect(row).toMatchObject({
      originalFileUniqueId: input.fileUniqueId,
      mediaType: "photo",
      width: 640,
      height: 480,
    });
    const upload = callsToOwner("sendPhoto")
      .filter((call) => call.files?.length)
      .at(-1);
    const metadata = await sharp(upload?.files?.[0]?.bytes ?? Buffer.alloc(0)).metadata();
    expect([metadata.width, metadata.height]).toEqual([640, 480]);
  });
});
