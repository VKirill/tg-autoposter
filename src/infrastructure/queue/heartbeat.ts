import type { Redis } from "ioredis";

import { systemClock, type Clock } from "../../shared/index.js";
import type { Logger } from "../logger/index.js";

export const WORKER_HEARTBEAT_KEY = "worker:heartbeat";

export interface WorkerHeartbeat {
  readonly at: Date;
  readonly version: string;
}

export interface StartHeartbeatOptions {
  readonly redis: Redis;
  readonly logger: Logger;
  readonly version: string;
  readonly intervalMs?: number;
  readonly ttlSeconds?: number;
  readonly clock?: Clock;
}

export interface HeartbeatHandle {
  stop(): Promise<void>;
}

/**
 * Publishes the worker's liveness for `/readyz` and the webhook-server watcher.
 * The key is intentionally left to expire on shutdown: a dead worker must look dead.
 */
export function startHeartbeat(options: StartHeartbeatOptions): HeartbeatHandle {
  const intervalMs = options.intervalMs ?? 30_000;
  const ttlSeconds = options.ttlSeconds ?? 90;
  const clock = options.clock ?? systemClock;
  const logger = options.logger.child({ component: "worker-heartbeat" });

  const write = (): void => {
    const payload = JSON.stringify({
      at: clock.now().toISOString(),
      version: options.version,
      pid: process.pid,
    });
    void options.redis
      .set(WORKER_HEARTBEAT_KEY, payload, "EX", ttlSeconds)
      .catch((error: unknown) => {
        logger.warn({ err: error }, "heartbeat write failed");
      });
  };

  write();
  const timer = setInterval(write, intervalMs);
  timer.unref();

  return {
    stop: () => {
      clearInterval(timer);
      return Promise.resolve();
    },
  };
}

/** Reads the worker heartbeat; malformed or incomplete values count as missing. */
export async function readWorkerHeartbeat(redis: Redis): Promise<WorkerHeartbeat | null> {
  const raw = await redis.get(WORKER_HEARTBEAT_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (typeof record.at !== "string" || typeof record.version !== "string") return null;
    const at = new Date(record.at);
    if (Number.isNaN(at.getTime())) return null;
    return { at, version: record.version };
  } catch {
    return null;
  }
}
