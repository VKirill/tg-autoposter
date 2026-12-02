import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";

export interface RateLimitOptions {
  readonly redis: Redis;
}

/**
 * Shared Redis-backed HTTP rate limiting. Routes opt in with
 * `config: { rateLimit: { max, timeWindow: "1 minute" } }`.
 */
export async function registerRateLimit(
  server: FastifyInstance,
  options: RateLimitOptions,
): Promise<void> {
  await server.register(rateLimit, {
    global: false,
    redis: options.redis,
    nameSpace: "http-rl-",
    keyGenerator: (request) => request.ip,
  });
}
