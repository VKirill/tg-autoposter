import type { Bot } from "grammy";

import type { Logger } from "../logger/index.js";
import { ALLOWED_UPDATES } from "./allowed-updates.js";
import type { BotRegistry } from "./bot-registry.js";
import type { BotContext } from "./context.js";
import { describeTelegramError } from "./telegram-errors.js";

/** Long polling for instances without a public URL (`UPDATES_MODE=polling`). */
export interface PollingManager {
  start(botId: string): Promise<void>;
  stop(botId: string): Promise<void>;
  stopAll(): Promise<void>;
  running(): readonly string[];
}

export function createPollingManager(options: {
  registry: BotRegistry;
  logger: Logger;
}): PollingManager {
  const logger = options.logger.child({ component: "polling" });
  const running = new Map<string, Bot<BotContext>>();

  async function stop(botId: string): Promise<void> {
    const bot = running.get(botId);
    if (!bot) return;
    running.delete(botId);
    await bot.stop();
    logger.info({ botId }, "polling stopped");
  }

  return {
    async start(botId) {
      if (running.has(botId)) return;
      const bot = await options.registry.get(botId);
      if (!bot) {
        logger.warn({ botId }, "polling skipped: bot unavailable");
        return;
      }
      running.set(botId, bot);
      bot.catch((error) => {
        logger.error(
          { botId, updateId: error.ctx.update.update_id, ...describeTelegramError(error.error) },
          "polling update failed",
        );
      });
      // Not awaited: bot.start() resolves only when polling stops.
      bot
        .start({
          allowed_updates: [...ALLOWED_UPDATES],
          drop_pending_updates: false,
          onStart: () => logger.info({ botId }, "polling started"),
        })
        .catch((error: unknown) => {
          running.delete(botId);
          logger.error({ botId, ...describeTelegramError(error) }, "polling stopped with error");
        });
    },
    stop,
    async stopAll() {
      await Promise.all([...running.keys()].map((botId) => stop(botId)));
    },
    running: () => [...running.keys()],
  };
}
