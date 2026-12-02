import { Redis } from "ioredis";

import { withTimeout } from "../../shared/index.js";
import type { Logger } from "../logger/index.js";

export type RedisRole = "queue" | "worker";

export interface RedisConnectionOptions {
  readonly url: string;
  readonly logger: Logger;
  readonly role: RedisRole;
  /** Fail fast instead of retrying forever; used by readiness probes and tests. */
  readonly connectTimeoutMs?: number;
}

/** Host and port only; the password never leaves this function. */
export function describeRedisUrl(url: string): { host: string; port: string; db: string } {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port || "6379",
    db: parsed.pathname.replace(/^\//, "") || "0",
  };
}

/**
 * Creates an ioredis client. Workers need `maxRetriesPerRequest: null` so
 * blocking commands survive reconnects (BullMQ requirement); queue producers
 * keep a bounded retry count so callers get an error instead of hanging.
 */
export function createRedisConnection(options: RedisConnectionOptions): Redis {
  const logger = options.logger.child({ component: "redis", connection: options.role });
  const target = describeRedisUrl(options.url);

  const client = new Redis(options.url, {
    maxRetriesPerRequest: options.role === "worker" ? null : 3,
    connectTimeout: options.connectTimeoutMs ?? 10_000,
    lazyConnect: false,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
  });

  let wasReady = false;
  client.on("ready", () => {
    if (wasReady) {
      logger.info(target, "redis reconnected");
    } else {
      logger.info(target, "redis connected");
    }
    wasReady = true;
  });
  client.on("reconnecting", (delayMs: number) =>
    logger.warn({ ...target, delayMs }, "redis reconnecting"),
  );
  client.on("error", (error: Error) => logger.warn({ ...target, err: error }, "redis error"));
  client.on("end", () => logger.debug(target, "redis connection ended"));

  return client;
}

/** PING with a timeout; rejects when Redis is unreachable. */
export async function pingRedis(client: Redis, timeoutMs = 2_000): Promise<void> {
  const reply = await withTimeout(client.ping(), timeoutMs, "redis ping");
  if (reply !== "PONG") {
    throw new Error(`Unexpected redis PING reply`);
  }
}

/** Graceful QUIT, falling back to disconnect when the server is unreachable. */
export async function closeRedis(client: Redis, timeoutMs = 2_000): Promise<void> {
  if (client.status === "end") return;
  try {
    await withTimeout(client.quit(), timeoutMs, "redis quit");
  } catch {
    client.disconnect();
  }
}
