import type { Redis } from "ioredis";

export const LLM_QUOTA_TTL_SECONDS = 172_800;

export type LlmQuotaConsumeResult =
  | { readonly ok: true; readonly remaining: number }
  | { readonly ok: false; readonly limit: number };

export interface LlmQuota {
  consume(tenantId: string, userId: number, now: Date): Promise<LlmQuotaConsumeResult>;
  refund(tenantId: string, userId: number, now: Date): Promise<void>;
  remaining(tenantId: string, userId: number, now: Date): Promise<number>;
  key(tenantId: string, userId: number, now: Date): string;
}

function dayOf(now: Date): string {
  return now.toISOString().slice(0, 10).replaceAll("-", "");
}

/** Daily per-user AI quota counter in Redis; the day boundary is UTC. */
export function createLlmQuota(deps: { redis: Redis; limit: number }): LlmQuota {
  const key = (tenantId: string, userId: number, now: Date): string =>
    `llm:quota:${tenantId}:${userId}:${dayOf(now)}`;

  return {
    key,
    async consume(tenantId, userId, now) {
      const quotaKey = key(tenantId, userId, now);
      const value = await deps.redis.incr(quotaKey);
      if (value === 1) await deps.redis.expire(quotaKey, LLM_QUOTA_TTL_SECONDS);
      if (value > deps.limit) {
        await deps.redis.decr(quotaKey);
        return { ok: false, limit: deps.limit };
      }
      return { ok: true, remaining: deps.limit - value };
    },

    async remaining(tenantId, userId, now) {
      const value = Number((await deps.redis.get(key(tenantId, userId, now))) ?? "0");
      return Math.max(0, deps.limit - (Number.isFinite(value) ? value : 0));
    },

    async refund(tenantId, userId, now) {
      const quotaKey = key(tenantId, userId, now);
      const value = await deps.redis.decr(quotaKey);
      if (value < 0) await deps.redis.set(quotaKey, "0", "EX", LLM_QUOTA_TTL_SECONDS);
    },
  };
}
