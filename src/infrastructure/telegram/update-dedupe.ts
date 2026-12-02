import type { Redis } from "ioredis";

import type { Logger } from "../logger/index.js";

export interface UpdateDedupe {
  /** True the first time an update id is seen for a bot within 24 hours. */
  isFirst(botId: string, updateId: number): Promise<boolean>;
}

/**
 * Telegram re-delivers an update when the webhook answer is late or lost.
 * `SET tg:upd:<botUuid>:<update_id> 1 NX EX 86400` marks it as seen.
 */
export function createUpdateDedupe(redis: Redis, logger: Logger): UpdateDedupe {
  const log = logger.child({ component: "update-dedupe" });
  return {
    async isFirst(botId, updateId) {
      try {
        const reply = await redis.set(`tg:upd:${botId}:${updateId}`, "1", "EX", 86_400, "NX");
        return reply === "OK";
      } catch (error) {
        // Processing a rare duplicate beats dropping updates while Redis is down.
        log.warn({ botId, updateId, err: error }, "update dedupe unavailable");
        return true;
      }
    },
  };
}
