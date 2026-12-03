import { mkdir } from "node:fs/promises";

import type { Queue } from "bullmq";

import type { AppConfig, GoogleServiceAccount } from "../infrastructure/config/index.js";
import {
  createSecretBox,
  createSignedTokenCodec,
  parseEncryptionKey,
} from "../infrastructure/crypto/index.js";
import { createDatabase } from "../infrastructure/db/index.js";
import {
  createGoogleCalendarClient,
  createGoogleSheetsClient,
  type CalendarClient,
  type SheetsClient,
} from "../infrastructure/google/index.js";
import { createDeepSeekClient } from "../infrastructure/llm/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import { createMtprotoViews, type MtprotoViews } from "../infrastructure/mtproto/index.js";
import {
  checkMediaTools,
  MediaError,
  mediaFileLimits,
  sweepStaleTempDirs,
  type MediaFileLimits,
} from "../infrastructure/media/index.js";
import { HOUR_MS, type Clock } from "../shared/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createBotRateLimiter,
  createDispatchingProcessor,
  createQueue,
  createRedisConnection,
  createSystemProcessor,
  createWorker,
  removeScheduler,
  startHeartbeat,
  withBotGuard,
  upsertScheduler,
  type JobRegistration,
  type QueueName,
  type SchedulerRegistration,
  type WorkerHandle,
} from "../infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createMenuRegistry,
  createPendingInputStore,
} from "../infrastructure/telegram/index.js";
import {
  classifyFailure,
  createAdminModule,
  createWebhookHealthAlertHandler,
  type AdminModule,
} from "../modules/admin/index.js";
import { createAnalyticsModule } from "../modules/analytics/index.js";
import { createAudienceModule, type AudienceNotifier } from "../modules/audience/index.js";
import { createChannelsModule } from "../modules/channels/index.js";
import {
  CALENDAR_NIGHTLY_SCHEDULER_ID,
  SHEETS_NIGHTLY_SCHEDULER_ID,
  createIntegrationsModule,
  type NotionReaderFactory,
} from "../modules/integrations/index.js";
import { createMediaModule } from "../modules/media/index.js";
import { createPostsModule } from "../modules/posts/index.js";
import {
  createTemplatesModule,
  disabledAiShortener,
  type AiShortener,
} from "../modules/templates/index.js";
import {
  createBotCredentialsProvider,
  createTenantsModule,
  type WebhookHealthSummary,
} from "../modules/tenants/index.js";
import { createBotApiProvider } from "./bot-api-provider.js";
import { createTenantDirectory } from "./tenant-directory.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { Lifecycle } from "./lifecycle.js";
import { loadI18n, updatesTargetOf } from "./webhook-server.js";

export interface WorkerApp {
  readonly lifecycle: Lifecycle;
  readonly workers: readonly WorkerHandle[];
  readonly admin: AdminModule;
}

export interface StartOptions {
  readonly exit?: (code: number) => void;
  /** Fixed time for tests; defaults to the system clock. */
  readonly clock?: Clock;
  /** Test-only dependency substitutions; production apps use the defaults. */
  readonly overrides?: {
    readonly aiShortener?: AiShortener;
    readonly mediaFileLimits?: MediaFileLimits;
    readonly sheetsClient?: SheetsClient;
    readonly sheetsClientFactory?: (sa: GoogleServiceAccount) => SheetsClient;
    readonly calendarClientFactory?: (sa: GoogleServiceAccount) => CalendarClient;
    readonly views?: MtprotoViews | null;
    readonly notionReaderFactory?: NotionReaderFactory;
  };
}

/** Queues that run one job at a time. */
const SERIAL_QUEUES = new Set<QueueName>([QUEUE_NAMES.maintenance]);

/** Worker concurrency per queue (default 5). */
const CONCURRENCY: Partial<Record<QueueName, number>> = {
  [QUEUE_NAMES.publish]: 10,
  [QUEUE_NAMES.media]: 2,
  [QUEUE_NAMES.integrations]: 4,
  [QUEUE_NAMES.stats]: 4,
};

/**
 * Composition root of the worker process: module job processors, their
 * schedulers and the `system` queue.
 */
export async function startWorker(
  config: AppConfig,
  logger: Logger,
  options: StartOptions = {},
): Promise<WorkerApp> {
  const lifecycle = new Lifecycle({
    logger,
    timeoutMs: config.shutdownTimeoutMs,
    ...(options.exit ? { exit: options.exit } : {}),
  });

  try {
    const database = createDatabase({ url: config.databaseUrl, logger });
    lifecycle.register("postgres", () => database.close());

    const connection = createRedisConnection({ url: config.redisUrl, logger, role: "worker" });
    lifecycle.register("redis", () => closeRedis(connection));
    const queueRedis = createRedisConnection({ url: config.redisUrl, logger, role: "queue" });
    lifecycle.register("redis:queue", () => closeRedis(queueRedis));

    await mkdir(config.mediaDir, { recursive: true });
    await sweepStaleTempDirs(config.mediaDir, 6 * HOUR_MS, logger);
    try {
      await checkMediaTools(logger);
    } catch (error) {
      if (!(error instanceof MediaError)) throw error;
    }

    const i18n = await loadI18n(config, logger);
    const mediaPreviewCodec = createSignedTokenCodec(
      parseEncryptionKey(config.encryptionKey),
      "media-preview",
    );
    const secretBox = createSecretBox({
      key: parseEncryptionKey(config.encryptionKey),
      ...(config.encryptionKeyPrevious
        ? { previousKey: parseEncryptionKey(config.encryptionKeyPrevious) }
        : {}),
    });
    const apiFactory = createApiFactory({
      apiRoot: config.telegramApiRoot,
      maxRetryAttempts: 3,
      maxDelaySeconds: 30,
      rethrowHttpErrors: true,
    });
    const registry = createBotRegistry({
      provider: createBotCredentialsProvider({ db: database.db, secretBox, logger }),
      apiFactory,
      logger,
    });
    const pendingInput = createPendingInputStore(queueRedis);
    const webhookHealthSummaryHandler: {
      current?: (summary: WebhookHealthSummary) => Promise<void>;
    } = {};
    const tenants = createTenantsModule({
      db: database.db,
      config: {
        hostedMode: config.hostedMode,
        updates: updatesTargetOf(config),
        botToken: config.botToken,
        adminTelegramIds: config.adminTelegramIds,
        sourceCodeUrl: config.sourceCodeUrl,
        supportUrl: config.supportUrl,
        updatesChannelUrl: config.updatesChannelUrl,
        defaultLocale: config.defaultLocale,
        defaultTimezone: config.defaultTimezone,
      },
      secretBox,
      apiFactory,
      registry,
      i18n,
      pendingInput,
      menuRegistry: createMenuRegistry(),
      onWebhookHealthSummary: async (summary) => {
        await webhookHealthSummaryHandler.current?.(summary);
      },
      logger,
      ...(options.clock ? { clock: options.clock } : {}),
    });

    const getBotApi = createBotApiProvider(registry, { requireBot: true });
    const tenantDirectory = createTenantDirectory(tenants);
    const channels = createChannelsModule({
      db: database.db,
      redis: queueRedis,
      logger,
      i18n,
      config: { defaultTimezone: config.defaultTimezone },
      getBotApi,
      tenantDirectory,
      // The worker handles no updates, so there is no menu to open.
      openMainMenu: () => Promise.resolve(),
      ...(options.clock ? { clock: options.clock } : {}),
    });

    // Producer queues are created first: modules enqueue follow-up jobs from job handlers.
    const queues = new Map<QueueName, Queue>();
    const producer = (name: QueueName): Queue => {
      const existing = queues.get(name);
      if (existing) return existing;
      const queue = createQueue(name, queueRedis);
      queues.set(name, queue);
      lifecycle.register(`queue:${name}`, () => queue.close());
      return queue;
    };
    const rateLimiter = createBotRateLimiter({
      redis: queueRedis,
      botRatePerSecond: config.botSendRatePerSecond,
      logger,
    });
    const aiShortenerRef = { current: disabledAiShortener };
    const forwardingAiShortener: AiShortener = {
      get enabled() {
        return aiShortenerRef.current.enabled;
      },
      shorten: (request) => aiShortenerRef.current.shorten(request),
    };
    const posts = createPostsModule({
      db: database.db,
      redis: queueRedis,
      logger,
      i18n,
      queues: {
        publish: producer(QUEUE_NAMES.publish),
        postLifecycle: producer(QUEUE_NAMES.postLifecycle),
      },
      channels: channels.api,
      tenantDirectory,
      getBotApi,
      rateLimiter,
      ...(options.clock ? { clock: options.clock } : {}),
    });
    const templates = createTemplatesModule({
      db: database.db,
      logger,
      i18n,
      defaultLocale: config.defaultLocale,
      posts: posts.api,
      channels: channels.api,
      tenantDirectory,
      getBotApi,
      rateLimiter,
      postLifecycleQueue: producer(QUEUE_NAMES.postLifecycle),
      mediaQueue: producer(QUEUE_NAMES.media),
      integrationsQueue: producer(QUEUE_NAMES.integrations),
      publicBaseUrl: config.publicBaseUrl,
      mediaDir: config.mediaDir,
      richMessagesEnabled: config.richMessagesEnabled,
      mediaPreviewCodec,
      aiShortener: options.overrides?.aiShortener ?? forwardingAiShortener,
      apiRoot: config.telegramApiRoot,
      registerChannelCardSection: channels.registerChannelCardSection,
    });
    posts.registerRenderHooks(templates.renderHooks);

    const views =
      options.overrides?.views !== undefined
        ? options.overrides.views
        : createMtprotoViews(
            config.mtprotoEnabled
              ? {
                  apiId: config.telegramApiId as number,
                  apiHash: config.telegramApiHash as string,
                  session: config.mtprotoSession as string,
                }
              : undefined,
            logger,
          );
    if (views) lifecycle.register("mtproto", () => views.close());
    const analytics = createAnalyticsModule({
      db: database.db,
      logger,
      i18n,
      channels: channels.api,
      posts: posts.api,
      tenantDirectory,
      templates,
      views,
      viewsEnabled: config.mtprotoEnabled,
      publicBaseUrl: config.publicBaseUrl,
      statsQueue: producer(QUEUE_NAMES.stats),
      notificationsQueue: producer(QUEUE_NAMES.notifications),
      defaultTimezone: config.defaultTimezone,
      getBotApi,
      rateLimiter,
      // The worker never renders interactive post cards.
      renderPostCard: () => Promise.resolve(),
      ...(options.clock ? { clock: options.clock } : {}),
    });
    posts.registerPublishGate(analytics.publishGates[0]);
    for (const transformer of analytics.contentTransformers) {
      posts.registerContentTransformer(transformer);
    }
    posts.registerPostMenuContribution(analytics.menuContribution);
    if (analytics.publishedListener) posts.registerPublishedListener(analytics.publishedListener);

    const media = createMediaModule({
      db: database.db,
      logger,
      config: { mediaDir: config.mediaDir },
      fileLimits: options.overrides?.mediaFileLimits ?? mediaFileLimits(config.telegramApiRoot),
      mediaQueue: producer(QUEUE_NAMES.media),
      rateLimiter,
      getBotApi,
      posts,
      templates,
      channels,
      i18n,
      getUserLocale: (telegramUserId) => tenantDirectory.getUserLocale(telegramUserId),
      notifyUser: async (n) => {
        await channels.api.notifyUsers(
          n.botId,
          [n.telegramUserId],
          n.key,
          n.params,
          n.buttons ? { reply_markup: { inline_keyboard: n.buttons } } : undefined,
        );
      },
    });
    posts.registerPublishGate(media.publishGate);
    posts.registerContentTransformer(media.contentTransformer);
    posts.registerPostMenuContribution(media.menuContribution);

    // Rights warnings reach tenant admins through the channels notifier.
    const audienceNotifier: AudienceNotifier = {
      async notifyChannelManagers(tenantId, channelId, messageKey, params) {
        const channel = await channels.api.getChannel({ tenantId }, channelId);
        if (!channel) return;
        await channels.api.notifyTenantAdmins(tenantId, channel.botId, messageKey, params);
      },
    };
    const audience = createAudienceModule({
      db: database.db,
      redis: queueRedis,
      queues: { audience: producer(QUEUE_NAMES.audience) },
      channels: channels.api,
      posts: posts.api,
      i18n,
      logger,
      notifier: audienceNotifier,
      botApi: getBotApi,
      tenantDirectory,
      ...(options.clock ? { clock: options.clock } : {}),
    });

    const llmClient = config.llmApiKey
      ? createDeepSeekClient({
          apiKey: config.llmApiKey,
          baseUrl: config.llmBaseUrl,
          model: config.llmModel,
          logger,
        })
      : undefined;
    const serviceAccount = config.googleServiceAccount;
    const sheetsClient = serviceAccount
      ? (options.overrides?.sheetsClientFactory?.(serviceAccount) ??
        options.overrides?.sheetsClient ??
        createGoogleSheetsClient({ ...serviceAccount, logger }))
      : undefined;
    const calendarClient = serviceAccount
      ? (options.overrides?.calendarClientFactory?.(serviceAccount) ??
        createGoogleCalendarClient({ ...serviceAccount, logger }))
      : undefined;
    const sheetsServiceAccountEmail = serviceAccount?.clientEmail;
    const integrations = createIntegrationsModule({
      db: database.db,
      redis: queueRedis,
      logger,
      i18n,
      llmClient,
      sheetsClient,
      calendarClient,
      sheetsServiceAccountEmail,
      integrationsQueue: producer(QUEUE_NAMES.integrations),
      posts: posts.api,
      registerPostMenuContribution: posts.registerPostMenuContribution,
      onScheduleChanged: posts.onScheduleChanged,
      channels: channels.api,
      tenantDirectory,
      getBotApi,
      rateLimiter,
      secretBox,
      notionReaderFactory: options.overrides?.notionReaderFactory,
      llmDailyLimit: config.llmDailyLimit,
      defaultTimezone: config.defaultTimezone,
      pendingInput,
      publicBaseUrl: config.publicBaseUrl,
      mediaDir: config.mediaDir,
      ...(options.clock ? { clock: options.clock } : {}),
    });
    aiShortenerRef.current = integrations.aiAssistant.asShortener();

    const allQueues = {
      [QUEUE_NAMES.system]: producer(QUEUE_NAMES.system),
      [QUEUE_NAMES.publish]: producer(QUEUE_NAMES.publish),
      [QUEUE_NAMES.postLifecycle]: producer(QUEUE_NAMES.postLifecycle),
      [QUEUE_NAMES.media]: producer(QUEUE_NAMES.media),
      [QUEUE_NAMES.stats]: producer(QUEUE_NAMES.stats),
      [QUEUE_NAMES.audience]: producer(QUEUE_NAMES.audience),
      [QUEUE_NAMES.integrations]: producer(QUEUE_NAMES.integrations),
      [QUEUE_NAMES.notifications]: producer(QUEUE_NAMES.notifications),
      [QUEUE_NAMES.maintenance]: producer(QUEUE_NAMES.maintenance),
    };
    const admin = createAdminModule({
      db: database.db,
      redis: queueRedis,
      logger,
      config,
      i18n,
      queues: allQueues,
      tenants,
      channels,
      posts,
      registry,
      rateLimiter,
      ...(options.clock ? { clock: options.clock } : {}),
    });
    webhookHealthSummaryHandler.current = createWebhookHealthAlertHandler(admin.services.alerts);

    const jobs: readonly JobRegistration[] = [
      ...tenants.jobs,
      ...channels.jobs,
      ...templates.jobs,
      ...media.jobs,
      ...audience.jobs,
      ...analytics.jobs,
      ...integrations.jobs,
      ...admin.jobs,
      ...posts.jobs,
    ];
    const schedulers: readonly SchedulerRegistration[] = [
      ...tenants.schedulers,
      ...channels.schedulers,
      ...templates.schedulers,
      ...analytics.schedulers,
      ...integrations.schedulers,
      ...admin.schedulers,
      ...posts.schedulers,
    ];
    for (const name of new Set<QueueName>([
      ...jobs.map((job) => job.queue),
      ...schedulers.map((s) => s.queue),
    ])) {
      producer(name);
    }
    for (const scheduler of schedulers) {
      const queue = queues.get(scheduler.queue);
      if (!queue) continue;
      await upsertScheduler(queue, scheduler.schedulerId, scheduler.repeat, {
        name: scheduler.jobName,
        data: {},
      });
      logger.info(
        { queue: scheduler.queue, schedulerId: scheduler.schedulerId },
        "scheduler registered",
      );
    }

    for (const [enabled, schedulerId] of [
      [integrations.sheets.isEnabled(), SHEETS_NIGHTLY_SCHEDULER_ID],
      [integrations.calendar.isEnabled(), CALENDAR_NIGHTLY_SCHEDULER_ID],
    ] as const) {
      if (!enabled && (await removeScheduler(producer(QUEUE_NAMES.integrations), schedulerId))) {
        logger.info(
          { queue: QUEUE_NAMES.integrations, schedulerId },
          "scheduler removed: integration disabled",
        );
      }
    }

    const workers: WorkerHandle[] = [];
    const permanentFailureHook =
      (queue: QueueName) => (job: { id?: string; name: string }, error: Error) => {
        const reason = classifyFailure(error);
        if (reason === "bot_unavailable") return;
        void admin.services.failures
          .record({ queue, jobName: job.name, reason, jobId: job.id ?? "?" })
          .catch((recordError: unknown) => {
            logger.warn(
              { queue, jobName: job.name, err: recordError },
              "failure aggregation failed",
            );
          });
      };
    // Registered before worker hooks: shutdown closes workers first, then stops the heartbeat.
    let stopHeartbeat: () => Promise<void> = () => Promise.resolve();
    lifecycle.register("heartbeat", () => stopHeartbeat());

    for (const name of new Set(jobs.map((job) => job.queue))) {
      const worker = createWorker({
        queue: name,
        processor: withBotGuard(createDispatchingProcessor(name, jobs, logger), logger),
        connection,
        logger,
        concurrency: SERIAL_QUEUES.has(name) ? 1 : (CONCURRENCY[name] ?? 5),
        onPermanentFailure: permanentFailureHook(name),
      });
      lifecycle.register(`worker:${name}`, () => worker.close());
      workers.push(worker);
    }

    const system = createWorker({
      queue: QUEUE_NAMES.system,
      processor: createSystemProcessor(logger),
      connection,
      logger,
      concurrency: 1,
      onPermanentFailure: permanentFailureHook(QUEUE_NAMES.system),
    });
    lifecycle.register("worker:system", () => system.close());
    workers.push(system);

    await Promise.all(workers.map((worker) => worker.waitUntilReady()));
    const heartbeat = startHeartbeat({
      redis: queueRedis,
      logger,
      version: config.appVersion,
    });
    stopHeartbeat = heartbeat.stop;
    return { lifecycle, workers, admin };
  } catch (error) {
    logger.error({ err: error }, "worker failed to start");
    await lifecycle.shutdown("startup failed", 1);
    throw error;
  }
}

async function main(): Promise<void> {
  const { config, logger } = bootstrapProcess("worker");
  const app = await startWorker(config, logger, { exit: (code) => process.exit(code) });
  app.lifecycle.installProcessHandlers();
  logger.info({ queues: app.workers.map((worker) => worker.queue) }, "process ready");
}

if (isMainModule(import.meta.url)) {
  main().catch(() => {
    // Already logged and shut down by startWorker.
    process.exit(1);
  });
}
