import type { Redis } from "ioredis";

export const BATCH_LIMIT = 20;
const TTL_SECONDS = 3600;

export type ToggleResult =
  | { readonly ok: true; readonly selected: boolean; readonly count: number }
  | { readonly ok: false; readonly reason: "limit_reached"; readonly count: number };

/** Post numbers an editor picked for a batch edit; lives one hour after the last change. */
export interface BatchSelection {
  toggle(postNumber: number): Promise<ToggleResult>;
  list(): Promise<number[]>;
  clear(): Promise<void>;
}

export function batchSelectionKey(botId: string, telegramUserId: number): string {
  return `posts:batch:${botId}:${telegramUserId}`;
}

export function createBatchSelection(
  redis: Redis,
  botId: string,
  telegramUserId: number,
): BatchSelection {
  const key = batchSelectionKey(botId, telegramUserId);
  return {
    async toggle(postNumber) {
      const member = String(postNumber);
      if ((await redis.sismember(key, member)) === 1) {
        await redis.srem(key, member);
        await redis.expire(key, TTL_SECONDS);
        return { ok: true, selected: false, count: await redis.scard(key) };
      }
      const count = await redis.scard(key);
      if (count >= BATCH_LIMIT) return { ok: false, reason: "limit_reached", count };
      await redis.sadd(key, member);
      await redis.expire(key, TTL_SECONDS);
      return { ok: true, selected: true, count: count + 1 };
    },

    async list() {
      const members = await redis.smembers(key);
      return members.map(Number).sort((a, b) => a - b);
    },

    async clear() {
      await redis.del(key);
    },
  };
}
