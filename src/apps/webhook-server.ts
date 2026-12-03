import type { Queue } from "bullmq";
import type { FastifyInstance } from "fastify";
import type { Update } from "grammy/types";

import type { AppConfig } from "../infrastructure/config/index.js";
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
import type { Logger } from "../infrastructure/logger/index.js";
import { systemClock, type Clock } from "../shared/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createQueue,
  createRedisConnection,
  jobIdFor,
  pingRedis,
  readWorkerHeartbeat,
  type QueueName,
} from "../infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createPollingManager,
  createUpdateDedupe,
  registerWebhookRoute,
  type BotRegistry,
} from "../infrastructure/telegram/index.js";
import type { AdminModule } from "../modules/admin/index.js";
import type { AudienceModule } from "../modules/audience/index.js";
import {
  createBotCredentialsProvider,
  createWebhookSecretVerifier,
  type TenantsModule,
  type UpdatesTarget,
} from "../modules/tenants/index.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { composeBotRuntime, type BotRuntimeOverrides } from "./bot-runtime.js";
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
  readonly overrides?: BotRuntimeOverrides;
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
 * Composition root of the webhook server: health endpoints, webhook intake,
 * the primary bot bootstrap and polling when the instance has no public URL.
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
    const database = createDatabase({
      url: config.databaseUrl,
      logger,
      maxConnections: config.webhookDatabasePoolMax,
    });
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
    const webhookSecrets = createWebhookSecretVerifier({ db: database.db });
    const registry = createBotRegistry({
      provider: createBotCredentialsProvider({ db: database.db, secretBox, logger }),
      apiFactory,
      logger,
      onInvalidate: (botId) => webhookSecrets.invalidate(botId),
    });
    const polling = createPollingManager({ registry, logger });
    lifecycle.register("polling", () => polling.stopAll());
    const dedupe = createUpdateDedupe(redis, logger);
    const updates = updatesTargetOf(config);

    const queues = new Map<QueueName, Queue>();
    const producer = (name: QueueName): Queue => {
      const existing = queues.get(name);
      if (existing) return existing;
      const queue = createQueue(name, redis);
      queues.set(name, queue);
      lifecycle.register(`queue:${name}`, () => queue.close());
      return queue;
    };

    const runtime = composeBotRuntime({
      config,
      logger,
      db: database.db,
      redis,
      i18n,
      apiFactory,
      registry,
      secretBox,
      mediaPreviewCodec,
      updates,
      producer,
      polling,
      views: options.overrides?.views ?? null,
      ...(options.overrides ? { overrides: options.overrides } : {}),
      ...(options.clock ? { clock: options.clock } : {}),
    });
    const { tenants, audience, admin, templates, analytics } = runtime;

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
        secrets: webhookSecrets,
        dedupe,
        logger,
        timing: config.webhookTiming,
        ...(config.webhookUpdateProcessing === "queue"
          ? {
              enqueue: async (botId: string, update: Update) => {
                await runtime.queues[QUEUE_NAMES.webhook].add(
                  "update",
                  { botId, update },
                  {
                    jobId: jobIdFor("webhook", botId, update.update_id),
                    removeOnComplete: { age: 60, count: 100 },
                    removeOnFail: { age: 300, count: 100 },
                  },
                );
              },
            }
          : {}),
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
