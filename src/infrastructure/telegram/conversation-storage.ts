import type {
  ConversationKeyStorage,
  VersionedState,
  VersionedStateStorage,
} from "@grammyjs/conversations";
import type { Redis } from "ioredis";

import type { BotContext } from "./context.js";

/**
 * Conversation state in Redis as JSON with a TTL. A custom adapter on our
 * ioredis client (the official storage package targets another ioredis major).
 */
export function createRedisVersionedStorage<S>(
  redis: Redis,
  keyPrefix: string,
  ttlSeconds: number,
): VersionedStateStorage<string, S> {
  return {
    async read(key) {
      const raw = await redis.get(`${keyPrefix}${key}`);
      return raw === null ? undefined : (JSON.parse(raw) as VersionedState<S>);
    },
    async write(key, state) {
      await redis.set(`${keyPrefix}${key}`, JSON.stringify(state), "EX", ttlSeconds);
    },
    async delete(key) {
      await redis.del(`${keyPrefix}${key}`);
    },
  };
}

/** Conversation storage of one bot, keyed `tg:conv:<botUuid>:<chatId>` (24 h). */
export function conversationStorageFor<S>(
  redis: Redis,
  botId: string,
): ConversationKeyStorage<BotContext, S> {
  return {
    type: "key",
    version: 1,
    getStorageKey: (ctx) => (ctx.chatId === undefined ? undefined : String(ctx.chatId)),
    adapter: createRedisVersionedStorage<S>(redis, `tg:conv:${botId}:`, 86_400),
  };
}
