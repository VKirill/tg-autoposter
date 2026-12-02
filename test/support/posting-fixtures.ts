import { QueueEvents, type Job, type Queue } from "bullmq";
import { desc, eq } from "drizzle-orm";
import type { Message, MessageEntity, Update, User } from "grammy/types";
import type { Redis } from "ioredis";

import { startWebhookServer, type WebhookServerApp } from "../../src/apps/webhook-server.js";
import { startWorker, type WorkerApp } from "../../src/apps/worker.js";
import type { Database } from "../../src/infrastructure/db/index.js";
import type { Logger } from "../../src/infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createQueue,
  createRedisConnection,
} from "../../src/infrastructure/queue/index.js";
import { notes, posts, type NoteRow, type PostRow } from "../../src/modules/posts/schema.js";
import type { ManualClock } from "../../src/shared/index.js";
import { TEST_REDIS_URL, testConfig } from "../setup/services.js";
import { deliver, type ChannelTestEnv } from "./channel-fixtures.js";
import type { FakeBot, FakeBotApi } from "./fake-bot-api.js";
import type { TestDatabase } from "./test-database.js";

/** Webhook server and worker on one fresh database, with queue handles for assertions. */
export interface PostingApp {
  readonly app: WebhookServerApp;
  readonly worker: WorkerApp;
  readonly publish: Queue;
  readonly lifecycle: Queue;
  readonly publishEvents: QueueEvents;
  close(): Promise<void>;
}

/** Starts both processes against the fake Bot API, with an empty `publish` and `post-lifecycle`. */
export async function startPostingApp(input: {
  fake: FakeBotApi;
  testDb: TestDatabase;
  logger: Logger;
  clock: ManualClock;
  primary: FakeBot;
  adminId: number;
}): Promise<PostingApp> {
  const config = testConfig({
    DATABASE_URL: input.testDb.url,
    TELEGRAM_API_ROOT: input.fake.url,
    DEFAULT_LOCALE: "en",
    PUBLIC_BASE_URL: "https://tg.test",
    UPDATES_MODE: "webhook",
    HOSTED_MODE: "true",
    BOT_TOKEN: input.primary.token,
    ADMIN_TELEGRAM_IDS: String(input.adminId),
  });
  const redis: Redis = createRedisConnection({
    url: TEST_REDIS_URL,
    logger: input.logger,
    role: "queue",
  });
  const publish = createQueue(QUEUE_NAMES.publish, redis);
  const lifecycle = createQueue(QUEUE_NAMES.postLifecycle, redis);
  // Jobs left by earlier test files point at dropped databases.
  await publish.obliterate({ force: true });
  await lifecycle.obliterate({ force: true });

  const options = { exit: () => {}, clock: input.clock };
  const app = await startWebhookServer(config, input.logger, options);
  const worker = await startWorker(config, input.logger, options);
  const eventsConnection = createRedisConnection({
    url: TEST_REDIS_URL,
    logger: input.logger,
    role: "worker",
  });
  const publishEvents = new QueueEvents(QUEUE_NAMES.publish, { connection: eventsConnection });
  await publishEvents.waitUntilReady();

  return {
    app,
    worker,
    publish,
    lifecycle,
    publishEvents,
    async close() {
      await worker.lifecycle.shutdown("SIGTERM");
      await app.lifecycle.shutdown("SIGTERM");
      await publishEvents.close();
      await closeRedis(eventsConnection);
      await publish.close();
      await lifecycle.close();
      await closeRedis(redis);
    },
  };
}

let nextMessageId = 500_000;
let nextUpdateId = 900_000;
let nextFile = 1;

function privateMessage(from: User, fields: Record<string, unknown>): Update {
  nextMessageId += 1;
  nextUpdateId += 1;
  return {
    update_id: nextUpdateId,
    message: {
      message_id: nextMessageId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: from.id, type: "private", first_name: from.first_name },
      from,
      ...fields,
    } as unknown as Message,
  } as Update;
}

/** A private text with entities (no command entity). */
export function textUpdate(from: User, text: string, entities: MessageEntity[] = []): Update {
  return privateMessage(from, { text, ...(entities.length > 0 ? { entities } : {}) });
}

/** A private photo; `mediaGroupId` makes it one part of an album. */
export function photoUpdate(
  from: User,
  input: { caption?: string; captionEntities?: MessageEntity[]; mediaGroupId?: string } = {},
): Update {
  nextFile += 1;
  return privateMessage(from, {
    photo: [
      {
        file_id: `photo-${nextFile}-s`,
        file_unique_id: `uniq-${nextFile}-s`,
        width: 90,
        height: 90,
      },
      {
        file_id: `photo-${nextFile}`,
        file_unique_id: `uniq-${nextFile}`,
        width: 1280,
        height: 720,
      },
    ],
    ...(input.caption !== undefined ? { caption: input.caption } : {}),
    ...(input.captionEntities ? { caption_entities: input.captionEntities } : {}),
    ...(input.mediaGroupId ? { media_group_id: input.mediaGroupId } : {}),
  });
}

export function stickerUpdate(from: User): Update {
  return privateMessage(from, {
    sticker: {
      file_id: "sticker-1",
      file_unique_id: "sticker-u",
      type: "regular",
      width: 512,
      height: 512,
    },
  });
}

/** Sends an update to the tenant bot and waits for the webhook answer. */
export async function send(env: ChannelTestEnv, bot: FakeBot, update: Update): Promise<void> {
  await deliver(env, bot, update);
}

export async function latestPost(db: Database): Promise<PostRow | null> {
  const [row] = await db.select().from(posts).orderBy(desc(posts.number)).limit(1);
  return row ?? null;
}

export async function postById(db: Database, id: string): Promise<PostRow> {
  const [row] = await db.select().from(posts).where(eq(posts.id, id));
  if (!row) throw new Error(`post ${id} not found`);
  return row;
}

export async function noteById(db: Database, id: string): Promise<NoteRow> {
  const [row] = await db.select().from(notes).where(eq(notes.id, id));
  if (!row) throw new Error(`note ${id} not found`);
  return row;
}

export async function waitFor<T>(
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Promotes the delayed `publish-<postId>` job (if needed) and waits for it to finish. */
export async function runPublishJob(
  app: PostingApp,
  postId: string,
  timeoutMs = 15_000,
): Promise<unknown> {
  const job = (await app.publish.getJob(`publish-${postId}`)) as Job | undefined;
  if (!job) throw new Error(`no publish job for ${postId}`);
  if ((await job.getState()) === "delayed") await job.promote();
  return job.waitUntilFinished(app.publishEvents, timeoutMs);
}
