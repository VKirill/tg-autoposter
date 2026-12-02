import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../infrastructure/config/index.js";
import { createDatabase } from "../infrastructure/db/index.js";
import { createHttpServer, startHttpServer } from "../infrastructure/http/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import { closeRedis, createRedisConnection, pingRedis } from "../infrastructure/queue/index.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { Lifecycle } from "./lifecycle.js";

export interface WebhookServerApp {
  readonly server: FastifyInstance;
  readonly lifecycle: Lifecycle;
  readonly address: string;
}

export interface StartOptions {
  readonly exit?: (code: number) => void;
}

/**
 * Composition root of the webhook server: Postgres, Redis and HTTP with health
 * endpoints. Tenant bot webhooks are mounted here in the next milestone.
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

    const server = createHttpServer({
      logger,
      version: config.appVersion,
      exposeErrorDetails: config.nodeEnv === "development",
      readinessChecks: [
        { name: "postgres", check: (timeoutMs) => database.ping(timeoutMs) },
        { name: "redis", check: (timeoutMs) => pingRedis(redis, timeoutMs) },
      ],
    });
    lifecycle.register("http", () => server.close());

    const address = await startHttpServer(server, config.httpHost, config.httpPort);
    return { server, lifecycle, address };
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
