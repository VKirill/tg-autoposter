import { mkdir } from "node:fs/promises";

import type { Queue } from "bullmq";
import type { Update } from "grammy/types";

import type { AppConfig } from "../infrastructure/config/index.js";
import {
  createSecretBox,
  createSignedTokenCodec,
  parseEncryptionKey,
} from "../infrastructure/crypto/index.js";
import { createDatabase } from "../infrastructure/db/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import { createMtprotoViews } from "../infrastructure/mtproto/index.js";
import { checkMediaTools, MediaError, sweepStaleTempDirs } from "../infrastructure/media/index.js";
import { HOUR_MS, type Clock } from "../shared/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createDispatchingProcessor,
  createQueue,
  createRedisConnection,
  createSystemProcessor,
  createWorker,
  removeScheduler,
  startHeartbeat,
  upsertScheduler,
  withBotGuard,
  type QueueName,
  type WorkerHandle,
} from "../infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  describeTelegramError,
} from "../infrastructure/telegram/index.js";
import {
  classifyFailure,
  createWebhookHealthAlertHandler,
  type AdminModule,
} from "../modules/admin/index.js";
import {
  CALENDAR_NIGHTLY_SCHEDULER_ID,
  SHEETS_NIGHTLY_SCHEDULER_ID,
} from "../modules/integrations/index.js";
import {
  createBotCredentialsProvider,
  type WebhookHealthSummary,
} from "../modules/tenants/index.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { composeBotRuntime, type BotRuntimeOverrides } from "./bot-runtime.js";
import { Lifecycle } from "./lifecycle.js";
import { loadI18n, updatesTargetOf } from "./webhook-server.js";

export interface WorkerApp {
  readonly lifecycle: Lifecycle;
  readonly workers: readonly WorkerHandle[];
  readonly admin: AdminModule;
}

interface WebhookUpdateJob {
  readonly botId: string;
  readonly update: Update;
}

export interface StartOptions {
  readonly exit?: (code: number) => void;
  /** Fixed time for tests; defaults to the system clock. */
  readonly clock?: Clock;
  /** Test-only dependency substitutions; production apps use the defaults. */
  readonly overrides?: BotRuntimeOverrides;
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
 * Composition root of the worker process: queued webhook updates, module job
 * processors, their schedulers and the `system` queue.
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

    const queues = new Map<QueueName, Queue>();
    const producer = (name: QueueName): Queue => {
      const existing = queues.get(name);
      if (existing) return existing;
      const queue = createQueue(name, queueRedis);
      queues.set(name, queue);
      lifecycle.register(`queue:${name}`, () => queue.close());
      return queue;
    };
    const webhookHealthSummaryHandler: {
      current?: (summary: WebhookHealthSummary) => Promise<void>;
    } = {};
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

    const runtime = composeBotRuntime({
      config,
      logger,
      db: database.db,
      redis: queueRedis,
      i18n,
      apiFactory,
      registry,
      secretBox,
      mediaPreviewCodec,
      updates: updatesTargetOf(config),
      producer,
      requireBot: true,
      views,
      onWebhookHealthSummary: async (summary) => {
        await webhookHealthSummaryHandler.current?.(summary);
      },
      ...(options.overrides ? { overrides: options.overrides } : {}),
      ...(options.clock ? { clock: options.clock } : {}),
    });
    const { admin, integrations, tenants } = runtime;
    webhookHealthSummaryHandler.current = createWebhookHealthAlertHandler(admin.services.alerts);

    if (updatesTargetOf(config).mode === "webhook") {
      const botIds = await tenants.bots.listActiveBotIds();
      for (let start = 0; start < botIds.length; start += 50) {
        await Promise.all(
          botIds.slice(start, start + 50).map(async (botId) => {
            try {
              await registry.get(botId);
            } catch (error) {
              logger.error({ err: error, botId }, "bot preload failed");
            }
          }),
        );
      }
    }

    for (const name of new Set<QueueName>([
      ...runtime.jobs.map((job) => job.queue),
      ...runtime.schedulers.map((scheduler) => scheduler.queue),
    ])) {
      producer(name);
    }
    for (const scheduler of runtime.schedulers) {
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

    for (const name of new Set(runtime.jobs.map((job) => job.queue))) {
      const worker = createWorker({
        queue: name,
        processor: withBotGuard(createDispatchingProcessor(name, runtime.jobs, logger), logger),
        connection,
        logger,
        concurrency: SERIAL_QUEUES.has(name) ? 1 : (CONCURRENCY[name] ?? 5),
        onPermanentFailure: permanentFailureHook(name),
      });
      lifecycle.register(`worker:${name}`, () => worker.close());
      workers.push(worker);
    }

    const webhookWorker = createWorker<WebhookUpdateJob, void>({
      queue: QUEUE_NAMES.webhook,
      connection,
      logger,
      concurrency: 50,
      processor: async (job) => {
        try {
          const bot = await registry.get(job.data.botId);
          if (!bot) {
            logger.warn(
              { botId: job.data.botId },
              "queued webhook update skipped: bot unavailable",
            );
            return;
          }
          await bot.handleUpdate(job.data.update);
        } catch (error) {
          logger.error(
            {
              botId: job.data.botId,
              updateId: job.data.update.update_id,
              telegram: describeTelegramError(error),
            },
            "queued webhook update failed",
          );
        }
      },
    });
    lifecycle.register(`worker:${QUEUE_NAMES.webhook}`, () => webhookWorker.close());
    workers.push(webhookWorker);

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
