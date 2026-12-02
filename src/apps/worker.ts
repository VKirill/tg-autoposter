import type { AppConfig } from "../infrastructure/config/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createRedisConnection,
  createSystemProcessor,
  createWorker,
  type ManagedWorker,
  type SystemJobData,
  type SystemJobResult,
} from "../infrastructure/queue/index.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { Lifecycle } from "./lifecycle.js";

export interface WorkerApp {
  readonly lifecycle: Lifecycle;
  readonly workers: readonly ManagedWorker<SystemJobData, SystemJobResult>[];
}

export interface StartOptions {
  readonly exit?: (code: number) => void;
}

/**
 * Composition root of the worker process. Feature milestones register their
 * module job processors here; Foundation runs only the `system` queue.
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
    const connection = createRedisConnection({ url: config.redisUrl, logger, role: "worker" });
    lifecycle.register("redis", () => closeRedis(connection));

    const system = createWorker({
      queue: QUEUE_NAMES.system,
      processor: createSystemProcessor(logger),
      connection,
      logger,
      concurrency: 1,
    });
    lifecycle.register("worker:system", () => system.close());

    await system.worker.waitUntilReady();
    return { lifecycle, workers: [system] };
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
  logger.info({ queues: app.workers.map((managed) => managed.worker.name) }, "process ready");
}

if (isMainModule(import.meta.url)) {
  main().catch(() => {
    // Already logged and shut down by startWorker.
    process.exit(1);
  });
}
