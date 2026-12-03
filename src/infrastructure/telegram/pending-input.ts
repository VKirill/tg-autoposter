import type { Redis } from "ioredis";

/**
 * "The bot waits for text from this user" markers, e.g. after "Paste your
 * token". Keyed `tg:await:<botUuid>:<telegramUserId>`, 10 minutes by default.
 */
export interface PendingInput {
  readonly kind: string;
  readonly ref?: string;
  readonly createdAt: number;
}

export interface PendingInputStore {
  set(botId: string, userId: number, input: Omit<PendingInput, "createdAt">): Promise<void>;
  peek(botId: string, userId: number): Promise<PendingInput | null>;
  /** Reads and deletes atomically (`GETDEL`). */
  take(botId: string, userId: number): Promise<PendingInput | null>;
  clear(botId: string, userId: number): Promise<void>;
}

function keyFor(botId: string, userId: number): string {
  return `tg:await:${botId}:${userId}`;
}

function parse(raw: string | null): PendingInput | null {
  return raw === null ? null : (JSON.parse(raw) as PendingInput);
}

export function createPendingInputStore(
  redis: Redis,
  options: { ttlSeconds?: number } = {},
): PendingInputStore {
  const ttlSeconds = options.ttlSeconds ?? 600;
  return {
    async set(botId, userId, input) {
      const value: PendingInput = { ...input, createdAt: Date.now() };
      await redis.set(keyFor(botId, userId), JSON.stringify(value), "EX", ttlSeconds);
    },
    async peek(botId, userId) {
      return parse(await redis.get(keyFor(botId, userId)));
    },
    async take(botId, userId) {
      return parse(await redis.getdel(keyFor(botId, userId)));
    },
    async clear(botId, userId) {
      await redis.del(keyFor(botId, userId));
    },
  };
}
