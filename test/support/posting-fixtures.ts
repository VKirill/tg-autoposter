import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { QueueEvents, type Job, type Queue } from "bullmq";
import { and, asc, desc, eq } from "drizzle-orm";
import type { Message, MessageEntity, Update, User } from "grammy/types";
import type { Redis } from "ioredis";

import {
  startWebhookServer,
  type StartOptions,
  type WebhookServerApp,
} from "../../src/apps/webhook-server.js";
import { startWorker, type WorkerApp } from "../../src/apps/worker.js";
import type { Database } from "../../src/infrastructure/db/index.js";
import { createI18n, LOCALES_DIR } from "../../src/infrastructure/i18n/index.js";
import type { Logger } from "../../src/infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createQueue,
  createRedisConnection,
} from "../../src/infrastructure/queue/index.js";
import { channels, type ChannelRow } from "../../src/modules/channels/schema.js";
import { toChannelView } from "../../src/modules/channels/services/channel-service.js";
import { validate } from "../../src/modules/posts/models/post-content.js";
import {
  notes,
  postEvents,
  posts,
  type NoteRow,
  type PostRow,
} from "../../src/modules/posts/schema.js";
import type {
  HiddenContentValue,
  PostDefaultsValue,
  SignatureValue,
  TemplateButtonRow,
  TemplateProfile,
  WatermarkValue,
} from "../../src/modules/templates/models/template-values.js";
import { createInteractionStore } from "../../src/modules/templates/repositories/interaction-store.js";
import { channelTemplates } from "../../src/modules/templates/schema.js";
import { createTemplateStore } from "../../src/modules/templates/repositories/template-store.js";
import { createInteractionService } from "../../src/modules/templates/services/interaction-service.js";
import { createTemplateService } from "../../src/modules/templates/services/template-service.js";
import { createWatermarkSettingsService } from "../../src/modules/templates/services/watermark-settings-service.js";
import { ok, type ManualClock, type Result, type TenantContext } from "../../src/shared/index.js";
import { TEST_REDIS_URL, testConfig } from "../setup/services.js";
import {
  connectTestChannel,
  createTenantWithBot,
  deliver,
  pressButton,
  type ChannelTestEnv,
} from "./channel-fixtures.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./test-database.js";
import type { BotRightName } from "../../src/modules/channels/models/channel-rights.js";

/** Webhook server and worker on one fresh database, with queue handles for assertions. */
export interface PostingApp {
  readonly app: WebhookServerApp;
  readonly worker: WorkerApp;
  readonly publish: Queue;
  readonly lifecycle: Queue;
  readonly media: Queue;
  readonly integrations: Queue;
  readonly publishEvents: QueueEvents;
  readonly lifecycleEvents: QueueEvents;
  readonly mediaEvents: QueueEvents;
  readonly integrationsEvents: QueueEvents;
  close(): Promise<void>;
}

/** Starts both processes against the fake Bot API, with empty job queues. */
export async function startPostingApp(input: {
  fake: FakeBotApi;
  testDb: TestDatabase;
  logger: Logger;
  clock: ManualClock;
  primary: FakeBot;
  adminId: number;
  config?: NodeJS.ProcessEnv;
  overrides?: StartOptions["overrides"];
}): Promise<PostingApp> {
  const config = testConfig({
    DATABASE_URL: input.testDb.url,
    TELEGRAM_API_ROOT: input.fake.url,
    DEFAULT_LOCALE: "en",
    PUBLIC_BASE_URL: "https://tg.example.test",
    UPDATES_MODE: "webhook",
    HOSTED_MODE: "true",
    BOT_TOKEN: input.primary.token,
    ADMIN_TELEGRAM_IDS: String(input.adminId),
    ...input.config,
  });
  const redis: Redis = createRedisConnection({
    url: TEST_REDIS_URL,
    logger: input.logger,
    role: "queue",
  });
  const publish = createQueue(QUEUE_NAMES.publish, redis);
  const lifecycle = createQueue(QUEUE_NAMES.postLifecycle, redis);
  const media = createQueue(QUEUE_NAMES.media, redis);
  const integrations = createQueue(QUEUE_NAMES.integrations, redis);
  const notifications = createQueue(QUEUE_NAMES.notifications, redis);
  // Jobs left by earlier test files point at dropped databases.
  await publish.obliterate({ force: true });
  await lifecycle.obliterate({ force: true });
  await media.obliterate({ force: true });
  await integrations.obliterate({ force: true });
  await notifications.obliterate({ force: true });

  const options: StartOptions = {
    exit: () => {},
    clock: input.clock,
    ...(input.overrides ? { overrides: input.overrides } : {}),
  };
  const app = await startWebhookServer(config, input.logger, options);
  const worker = await startWorker(config, input.logger, options);
  const eventsConnection = createRedisConnection({
    url: TEST_REDIS_URL,
    logger: input.logger,
    role: "worker",
  });
  const publishEvents = new QueueEvents(QUEUE_NAMES.publish, { connection: eventsConnection });
  const lifecycleEvents = new QueueEvents(QUEUE_NAMES.postLifecycle, {
    connection: eventsConnection,
  });
  const mediaEvents = new QueueEvents(QUEUE_NAMES.media, { connection: eventsConnection });
  const integrationsEvents = new QueueEvents(QUEUE_NAMES.integrations, {
    connection: eventsConnection,
  });
  await Promise.all([
    publishEvents.waitUntilReady(),
    lifecycleEvents.waitUntilReady(),
    mediaEvents.waitUntilReady(),
    integrationsEvents.waitUntilReady(),
  ]);

  return {
    app,
    worker,
    publish,
    lifecycle,
    media,
    integrations,
    publishEvents,
    lifecycleEvents,
    mediaEvents,
    integrationsEvents,
    async close() {
      await worker.lifecycle.shutdown("SIGTERM");
      await app.lifecycle.shutdown("SIGTERM");
      await publishEvents.close();
      await lifecycleEvents.close();
      await mediaEvents.close();
      await integrationsEvents.close();
      await closeRedis(eventsConnection);
      await publish.close();
      await lifecycle.close();
      await media.close();
      await integrations.close();
      await notifications.close();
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

/** Promotes a job if it is delayed and waits until it finishes. */
export async function finishJob(
  queue: Queue,
  events: QueueEvents,
  jobId: string,
  timeoutMs = 10_000,
): Promise<unknown> {
  const job = (await queue.getJob(jobId)) as Job | undefined;
  if (!job) throw new Error(`no job ${jobId} in ${queue.name}`);
  if ((await job.getState()) === "delayed") await job.promote();
  try {
    return await job.waitUntilFinished(events, timeoutMs);
  } catch (error) {
    const fresh = (await queue.getJob(jobId)) as Job | undefined;
    throw new Error(`job ${jobId} did not finish: ${fresh?.failedReason ?? String(error)}`, {
      cause: error,
    });
  }
}

export async function eventsOf(db: Database, postId: string): Promise<string[]> {
  const rows = await db
    .select({ type: postEvents.type })
    .from(postEvents)
    .where(eq(postEvents.postId, postId))
    .orderBy(asc(postEvents.at));
  return rows.map((row) => row.type);
}

export const FULL_CHANNEL_RIGHTS: readonly BotRightName[] = [
  "can_post_messages",
  "can_edit_messages",
  "can_delete_messages",
  "can_invite_users",
];

export const FULL_FORUM_RIGHTS: readonly BotRightName[] = [
  "can_delete_messages",
  "can_pin_messages",
  "can_manage_topics",
  "can_invite_users",
];

/** Template writes a test applies through the real template service. */
export interface TemplateFixturePatch {
  readonly signature?: SignatureValue | null;
  readonly buttons?: readonly TemplateButtonRow[];
  readonly reactions?: readonly string[];
  readonly commentsButton?: boolean;
  readonly trackClicks?: boolean;
  readonly defaults?: Partial<PostDefaultsValue> & { readonly templateEnabled?: boolean };
  readonly watermark?: WatermarkValue | null;
}

export interface TemplatesFixture {
  setTemplate(
    channelId: string,
    profile: TemplateProfile,
    patch: TemplateFixturePatch,
  ): Promise<void>;
  setHidden(postId: string, buttonText: string, content: HiddenContentValue): Promise<void>;
  setQuiz(
    postId: string,
    quiz: { options: readonly string[]; correctIndex: number; explanation: string | null },
  ): Promise<void>;
}

/** One tenant bot with one connected chat, both processes running, calls cleared. */
export interface PostingFixture {
  readonly fake: FakeBotApi;
  readonly testDb: TestDatabase;
  readonly posting: PostingApp;
  readonly env: ChannelTestEnv;
  readonly bot: FakeBot;
  readonly channel: ChannelRow;
  readonly mediaDir: string;
  readonly templates: TemplatesFixture;
  db(): Database;
  /** Sends content as `user` and returns the new draft post. */
  draftFrom(user: User, update: Update): Promise<PostRow>;
  /** Publishes now through the draft menu and the real `publish` job. */
  publishNow(user: User, post: PostRow): Promise<unknown>;
  close(): Promise<void>;
}

function writeResult<T, E>(result: Result<T, E>): T {
  if (result.ok) return result.value;
  throw new Error(`template fixture write failed: ${String(result.error)}`);
}

let nextFixtureChatId = -1_009_600_000_000;

export async function createPostingFixture(options: {
  logger: Logger;
  clock: ManualClock;
  owner: User;
  adminId: number;
  channelKind?: "channel" | "forum" | "supergroup";
  title?: string;
  username?: string;
  discussionChatId?: number;
  config?: NodeJS.ProcessEnv;
  overrides?: StartOptions["overrides"];
}): Promise<PostingFixture> {
  const kind = options.channelKind ?? "channel";
  const fake = await startFakeBotApi();
  const testDb = await createTestDatabase(options.logger);
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), "tgap-media-"));
  const primary = fake.addBot({ username: "primary_bot", canManageBots: true });
  const posting = await startPostingApp({
    fake,
    testDb,
    logger: options.logger,
    clock: options.clock,
    primary,
    adminId: options.adminId,
    config: {
      MEDIA_DIR: mediaDir,
      RICH_MESSAGES_ENABLED: "true",
      ...options.config,
    },
    ...(options.overrides ? { overrides: options.overrides } : {}),
  });
  const env: ChannelTestEnv = { fake, app: posting.app, primary };
  const bot = await createTenantWithBot(env, options.owner, "tenant_bot");
  nextFixtureChatId -= 1;
  const chatId = nextFixtureChatId;
  await connectTestChannel(env, bot, {
    chatId,
    kind,
    title: options.title ?? "Main",
    rights: kind === "channel" ? FULL_CHANNEL_RIGHTS : FULL_FORUM_RIGHTS,
    from: options.owner,
    ...(options.username ? { username: options.username } : {}),
    ...(options.discussionChatId !== undefined ? { linkedChatId: options.discussionChatId } : {}),
  });
  const db = () => testDb.handle.db;
  const [channel] = await db().select().from(channels).where(eq(channels.telegramChatId, chatId));
  if (!channel) throw new Error(`channel ${chatId} not connected`);

  const i18n = await createI18n({
    localesDir: LOCALES_DIR,
    defaultLocale: "en",
    logger: options.logger,
  });
  const interactions = createInteractionService({
    store: createInteractionStore(db()),
    i18n,
    logger: options.logger,
  });
  const templateChannels = {
    async getChannel(tenant: TenantContext, channelId: string) {
      const [row] = await db().select().from(channels).where(eq(channels.id, channelId));
      return row && row.tenantId === tenant.tenantId ? toChannelView(row) : null;
    },
    requirePermission: () => Promise.resolve(ok("owner" as const)),
  };
  const watermarkService = createWatermarkSettingsService({
    db: db(),
    channels: templateChannels,
    logger: options.logger,
  });
  const templateService = createTemplateService({
    store: createTemplateStore(db()),
    posts: { validateContent: validate },
    channels: templateChannels,
    directory: {
      listTenantAdminIds: () => Promise.resolve([options.owner.id]),
      getUserLocale: () => Promise.resolve("en"),
    },
    getBotApi: () => Promise.resolve(null),
    rateLimiter: { acquire: () => Promise.resolve({ ok: true }) },
    i18n,
    defaultLocale: "en",
    logger: options.logger,
    extras: interactions.extras,
  });

  async function tenantOfChannel(channelId: string): Promise<TenantContext> {
    const [row] = await db().select().from(channels).where(eq(channels.id, channelId));
    if (!row) throw new Error(`channel ${channelId} not found`);
    return {
      tenantId: row.tenantId,
      botId: row.botId,
      actorTelegramId: options.owner.id,
      role: "owner",
    };
  }

  const templates: TemplatesFixture = {
    async setTemplate(channelId, profile, patch) {
      const tenant = await tenantOfChannel(channelId);
      if (patch.signature !== undefined) {
        const result =
          patch.signature === null
            ? await templateService.clearSignature(tenant, channelId, profile)
            : await templateService.setSignature(tenant, channelId, profile, patch.signature);
        writeResult(result);
      }
      if (patch.buttons !== undefined) {
        const result =
          patch.buttons.length === 0
            ? await templateService.clearButtons(tenant, channelId, profile)
            : await templateService.setButtons(tenant, channelId, profile, patch.buttons);
        writeResult(result);
      }
      if (patch.reactions !== undefined) {
        const result =
          patch.reactions.length === 0
            ? await templateService.clearReactions(tenant, channelId, profile)
            : await templateService.setReactions(tenant, channelId, profile, patch.reactions);
        writeResult(result);
      }
      if (patch.commentsButton !== undefined) {
        const current = await templateService.getTemplate(tenant, channelId, profile);
        if (current.commentsButton !== patch.commentsButton) {
          writeResult(await templateService.toggleComments(tenant, channelId, profile));
        }
      }
      if (patch.trackClicks !== undefined) {
        await db()
          .update(channelTemplates)
          .set({ trackClicks: patch.trackClicks })
          .where(
            and(eq(channelTemplates.channelId, channelId), eq(channelTemplates.profile, profile)),
          );
      }
      if (patch.defaults !== undefined) {
        writeResult(await templateService.setDefaults(tenant, channelId, profile, patch.defaults));
      }
      if (patch.watermark !== undefined) {
        writeResult(
          await watermarkService.setWatermark(tenant, channelId, profile, patch.watermark),
        );
      }
    },
    async setHidden(postId, buttonText, content) {
      const post = await postById(db(), postId);
      writeResult(await interactions.setHidden(post.tenantId, postId, buttonText, content));
    },
    async setQuiz(postId, quiz) {
      const post = await postById(db(), postId);
      writeResult(await interactions.setQuiz(post.tenantId, postId, quiz));
    },
  };

  fake.clearCalls();

  return {
    fake,
    testDb,
    posting,
    env,
    bot,
    channel,
    mediaDir,
    templates,
    db,
    async draftFrom(_user, update) {
      const before = (await latestPost(db()))?.number ?? 0;
      await deliver(env, bot, update);
      return waitFor(async () => {
        const post = await latestPost(db());
        return post && post.number > before ? post : null;
      });
    },
    async publishNow(user, post) {
      await pressButton(env, bot, user, `p|${post.number}|nowok`);
      return runPublishJob(posting, post.id);
    },
    async close() {
      // Stop the processes first: a failed assertion must not leave a worker
      // that takes the next test's jobs from the shared queue.
      await posting.close();
      await fake.close();
      await testDb.drop();
      await rm(mediaDir, { recursive: true, force: true });
    },
  };
}
