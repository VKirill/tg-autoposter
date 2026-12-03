import type { FastifyInstance } from "fastify";

import type { AppConfig, GoogleServiceAccount } from "../infrastructure/config/index.js";
import {
  createSecretBox,
  createSignedTokenCodec,
  parseEncryptionKey,
} from "../infrastructure/crypto/index.js";
import { createDatabase } from "../infrastructure/db/index.js";
import {
  createHttpServer,
  registerRateLimit,
  startHttpServer,
} from "../infrastructure/http/index.js";
import { LOCALES_DIR, createI18n, type I18n } from "../infrastructure/i18n/index.js";
import {
  createGoogleCalendarClient,
  createGoogleSheetsClient,
  type CalendarClient,
  type SheetsClient,
} from "../infrastructure/google/index.js";
import { createDeepSeekClient } from "../infrastructure/llm/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import type { MtprotoViews } from "../infrastructure/mtproto/index.js";
import { mediaFileLimits, type MediaFileLimits } from "../infrastructure/media/index.js";
import { systemClock, type Clock } from "../shared/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createBotRateLimiter,
  createQueue,
  createRedisConnection,
  pingRedis,
  readWorkerHeartbeat,
} from "../infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createMenuRegistry,
  createPendingInputStore,
  createPollingManager,
  createUpdateDedupe,
  registerWebhookRoute,
  type BotRegistry,
  type BotRuntimeControl,
} from "../infrastructure/telegram/index.js";
import {
  createBotCredentialsProvider,
  createTenantsModule,
  renderMainMenu,
  createWebhookSecretVerifier,
  type TenantsModule,
  type UpdatesTarget,
} from "../modules/tenants/index.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { createAdminModule, type AdminModule } from "../modules/admin/index.js";
import { createAnalyticsModule } from "../modules/analytics/index.js";
import { createChannelsModule } from "../modules/channels/index.js";
import {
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
  createAudienceModule,
  type AudienceModule,
  type AudienceNotifier,
} from "../modules/audience/index.js";
import { createBotApiProvider } from "./bot-api-provider.js";
import { createBotRuntimeControl } from "./bot-runtime.js";
import { createBotPipeline } from "./bot-pipeline.js";
import { createTenantDirectory } from "./tenant-directory.js";
import { Lifecycle } from "./lifecycle.js";

export interface WebhookServerApp {
  readonly server: FastifyInstance;
  readonly lifecycle: Lifecycle;
  readonly address: string;
  readonly tenants: TenantsModule;
  readonly registry: BotRegistry;
  readonly audience: AudienceModule;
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

/** Where Telegram sends updates, resolved from the config. */
export function updatesTargetOf(config: AppConfig): UpdatesTarget {
  return config.updatesMode === "webhook" && config.publicBaseUrl
    ? { mode: "webhook", publicBaseUrl: config.publicBaseUrl }
    : { mode: "polling" };
}

export async function loadI18n(config: AppConfig, logger: Logger): Promise<I18n> {
  try {
    return await createI18n({
      localesDir: LOCALES_DIR,
      defaultLocale: config.defaultLocale,
      logger,
    });
  } catch (error) {
    logger.error({ err: error }, "i18n load failed");
    throw error;
  }
}

/**
 * Composition root of the webhook server: health endpoints, the primary bot,
 * and every tenant bot through webhooks or long polling.
 */
export async function startWebhookServer(
  config: AppConfig,
  logger: Logger,
  options: StartOptions = {},
): Promise<WebhookServerApp> {
  const lifecycle = new Lifecycle({
    logger,
    timeoutMs: config.shutdownTimeoutMs,
    ...(options.exit ? { exit: options.exit } : {}),
  });

  try {
    const database = createDatabase({ url: config.databaseUrl, logger });
    lifecycle.register("postgres", () => database.close());

    const redis = createRedisConnection({ url: config.redisUrl, logger, role: "queue" });
    lifecycle.register("redis", () => closeRedis(redis));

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
      maxDelaySeconds: 5,
    });
    const registry = createBotRegistry({
      provider: createBotCredentialsProvider({ db: database.db, secretBox, logger }),
      apiFactory,
      logger,
    });
    const polling = createPollingManager({ registry, logger });
    lifecycle.register("polling", () => polling.stopAll());

    const pendingInput = createPendingInputStore(redis);
    const menuRegistry = createMenuRegistry();
    const dedupe = createUpdateDedupe(redis, logger);
    const updates = updatesTargetOf(config);

    const runtimeRef: { current: BotRuntimeControl | undefined } = { current: undefined };
    const tenants = createTenantsModule({
      db: database.db,
      config: {
        hostedMode: config.hostedMode,
        updates,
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
      menuRegistry,
      logger,
      ...(updates.mode === "polling"
        ? {
            hooks: {
              // A new token needs a new Bot, so polling restarts after every activation.
              onActivated: async (record) => {
                await polling.stop(record.id);
                await polling.start(record.id);
              },
              onDeactivated: (botId) => polling.stop(botId),
            },
          }
        : {}),
      runtime: () => runtimeRef.current,
      ...(options.clock ? { clock: options.clock } : {}),
    });
    runtimeRef.current = createBotRuntimeControl({
      registry,
      botService: tenants.bots,
      updatesMode: updates.mode,
      polling,
      logger,
    });

    const getBotApi = createBotApiProvider(registry);
    const tenantDirectory = createTenantDirectory(tenants);
    const channels = createChannelsModule({
      db: database.db,
      redis,
      logger,
      i18n,
      config: { defaultTimezone: config.defaultTimezone },
      getBotApi,
      tenantDirectory,
      openMainMenu: (ctx) => renderMainMenu(ctx, menuRegistry),
      ...(options.clock ? { clock: options.clock } : {}),
    });
    tenants.registerMemberResolver(channels.api.memberResolver);
    menuRegistry.add(channels.menuSections);

    // Producer queues close before Redis (hooks run in reverse order).
    const publishQueue = createQueue(QUEUE_NAMES.publish, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.publish}`, () => publishQueue.close());
    const postLifecycleQueue = createQueue(QUEUE_NAMES.postLifecycle, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.postLifecycle}`, () => postLifecycleQueue.close());
    const mediaQueue = createQueue(QUEUE_NAMES.media, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.media}`, () => mediaQueue.close());
    const integrationsQueue = createQueue(QUEUE_NAMES.integrations, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.integrations}`, () => integrationsQueue.close());
    const audienceQueue = createQueue(QUEUE_NAMES.audience, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.audience}`, () => audienceQueue.close());
    const rateLimiter = createBotRateLimiter({
      redis,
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
      redis,
      logger,
      i18n,
      queues: { publish: publishQueue, postLifecycle: postLifecycleQueue },
      channels: channels.api,
      tenantDirectory,
      getBotApi,
      rateLimiter,
      ...(options.clock ? { clock: options.clock } : {}),
    });
    const statsQueue = createQueue(QUEUE_NAMES.stats, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.stats}`, () => statsQueue.close());
    const notificationsQueue = createQueue(QUEUE_NAMES.notifications, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.notifications}`, () => notificationsQueue.close());
    const systemQueue = createQueue(QUEUE_NAMES.system, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.system}`, () => systemQueue.close());
    const maintenanceQueue = createQueue(QUEUE_NAMES.maintenance, redis);
    lifecycle.register(`queue:${QUEUE_NAMES.maintenance}`, () => maintenanceQueue.close());
    const allQueues = {
      [QUEUE_NAMES.system]: systemQueue,
      [QUEUE_NAMES.publish]: publishQueue,
      [QUEUE_NAMES.postLifecycle]: postLifecycleQueue,
      [QUEUE_NAMES.media]: mediaQueue,
      [QUEUE_NAMES.stats]: statsQueue,
      [QUEUE_NAMES.audience]: audienceQueue,
      [QUEUE_NAMES.integrations]: integrationsQueue,
      [QUEUE_NAMES.notifications]: notificationsQueue,
      [QUEUE_NAMES.maintenance]: maintenanceQueue,
    };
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
      postLifecycleQueue,
      mediaQueue,
      integrationsQueue,
      publicBaseUrl: config.publicBaseUrl,
      mediaDir: config.mediaDir,
      richMessagesEnabled: config.richMessagesEnabled,
      mediaPreviewCodec,
      aiShortener: options.overrides?.aiShortener ?? forwardingAiShortener,
      apiRoot: config.telegramApiRoot,
      registerChannelCardSection: channels.registerChannelCardSection,
    });
    posts.registerRenderHooks(templates.renderHooks);
    const analytics = createAnalyticsModule({
      db: database.db,
      logger,
      i18n,
      channels: channels.api,
      posts: posts.api,
      tenantDirectory,
      templates,
      views: options.overrides?.views ?? null,
      viewsEnabled: config.mtprotoEnabled,
      publicBaseUrl: config.publicBaseUrl,
      statsQueue,
      notificationsQueue,
      defaultTimezone: config.defaultTimezone,
      getBotApi,
      rateLimiter,
      renderPostCard: (ctx, tenant, postNumber) => posts.renderPostCard(ctx, tenant, postNumber),
      ...(options.clock ? { clock: options.clock } : {}),
    });
    posts.registerPublishGate(analytics.publishGates[0]);
    for (const transformer of analytics.contentTransformers) {
      posts.registerContentTransformer(transformer);
    }
    posts.registerPostMenuContribution(analytics.menuContribution);
    menuRegistry.add(analytics.menuSections);
    const media = createMediaModule({
      db: database.db,
      logger,
      config: { mediaDir: config.mediaDir },
      fileLimits: options.overrides?.mediaFileLimits ?? mediaFileLimits(config.telegramApiRoot),
      mediaQueue,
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
    menuRegistry.add(posts.menuSections);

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
      redis,
      queues: { audience: audienceQueue },
      channels: channels.api,
      posts: posts.api,
      i18n,
      logger,
      notifier: audienceNotifier,
      botApi: getBotApi,
      tenantDirectory,
      ...(options.clock ? { clock: options.clock } : {}),
    });
    channels.registerChannelCardSection(audience.cardSection);
    menuRegistry.add(audience.menuSections);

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
      redis,
      logger,
      i18n,
      llmClient,
      sheetsClient,
      calendarClient,
      sheetsServiceAccountEmail,
      integrationsQueue,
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
    for (const section of integrations.cardSections) channels.registerChannelCardSection(section);
    menuRegistry.add(integrations.menuSections);

    const admin = createAdminModule({
      db: database.db,
      redis,
      logger,
      config,
      i18n,
      queues: allQueues,
      tenants,
      channels,
      posts,
      registry,
      rateLimiter,
      ...(runtimeRef.current ? { runtime: runtimeRef.current } : {}),
      ...(options.clock ? { clock: options.clock } : {}),
    });
    menuRegistry.add(admin.menuSections);

    // Module composers in index.md order: channels first, posts last.
    const pipeline = createBotPipeline({
      i18n,
      logger,
      redis,
      tenants,
      publicComposers: [templates.publicComposer],
      moduleComposers: [
        channels.composer,
        templates.composer,
        media.composer,
        audience.composer,
        analytics.composer,
        integrations.composer,
        admin.composer,
        posts.composer,
      ],
    });
    registry.setInstaller(pipeline.install);

    // Without BOT_TOKEN this only logs WARN `primary bot disabled` and touches nothing.
    const primary = await tenants.instance.ensurePrimaryBot();
    if (primary) await tenants.instance.syncAdmins();

    const heartbeatTimer = setInterval(() => {
      void admin.services.heartbeatWatcher.check();
    }, 60_000);
    heartbeatTimer.unref();
    lifecycle.register("heartbeat-watcher", () => {
      clearInterval(heartbeatTimer);
      return Promise.resolve();
    });

    const clock = options.clock ?? systemClock;
    const readinessChecks = [
      { name: "postgres", check: (timeoutMs: number) => database.ping(timeoutMs) },
      { name: "redis", check: (timeoutMs: number) => pingRedis(redis, timeoutMs) },
      ...(config.nodeEnv === "production"
        ? [
            {
              name: "worker",
              check: async () => {
                const heartbeat = await readWorkerHeartbeat(redis);
                if (!heartbeat || clock.nowMs() - heartbeat.at.getTime() > 90_000) {
                  throw new Error("worker heartbeat missing");
                }
              },
            },
          ]
        : []),
    ];
    const server = createHttpServer({
      logger,
      version: config.appVersion,
      exposeErrorDetails: config.nodeEnv === "development",
      readinessChecks,
    });
    lifecycle.register("http", () => server.close());
    await registerRateLimit(server, { redis });
    templates.registerRoutes(server);
    analytics.registerRoutes(server);
    if (updates.mode === "webhook") {
      registerWebhookRoute(server, {
        registry,
        secrets: createWebhookSecretVerifier({ db: database.db }),
        dedupe,
        logger,
      });
    }

    const address = await startHttpServer(server, config.httpHost, config.httpPort);

    let activeBots = 0;
    if (updates.mode === "polling") {
      for (const botId of await tenants.bots.listActiveBotIds()) {
        try {
          await polling.start(botId);
          activeBots += 1;
        } catch (error) {
          logger.error({ err: error, botId }, "polling start failed");
        }
      }
    } else {
      activeBots = (await tenants.bots.listActiveBotIds()).length;
    }
    logger.info({ mode: updates.mode, activeBots }, "bots ready");

    return { server, lifecycle, address, tenants, registry, audience, admin };
  } catch (error) {
    logger.error({ err: error }, "webhook server failed to start");
    await lifecycle.shutdown("startup failed", 1);
    throw error;
  }
}

async function main(): Promise<void> {
  const { config, logger } = bootstrapProcess("webhook-server");
  const app = await startWebhookServer(config, logger, { exit: (code) => process.exit(code) });
  app.lifecycle.installProcessHandlers();
  logger.info({ address: app.address }, "process ready");
}

if (isMainModule(import.meta.url)) {
  main().catch(() => {
    // Already logged and shut down by startWebhookServer.
    process.exit(1);
  });
}
