import type { Logger } from "../infrastructure/logger/index.js";
import type {
  BotRegistry,
  BotRuntimeControl,
  PollingManager,
} from "../infrastructure/telegram/index.js";
import type { BotService } from "../modules/tenants/index.js";

export interface BotRuntimeControlDeps {
  readonly registry: BotRegistry;
  readonly botService: BotService;
  readonly updatesMode: "webhook" | "polling";
  readonly polling: PollingManager;
  readonly logger: Logger;
}

/**
 * Applies an admin enable/disable decision to the running bots. Token handling
 * stays inside the tenants bot service; this composition only sequences the
 * Telegram call, the polling manager and the registry cache.
 */
export function createBotRuntimeControl(deps: BotRuntimeControlDeps): BotRuntimeControl {
  const log = deps.logger.child({ component: "bot-runtime" });
  return {
    async detach(botId) {
      try {
        if (deps.updatesMode === "polling") {
          await deps.polling.stop(botId);
        } else {
          const api = await deps.botService.getApiForRuntime(botId);
          if (!api) throw new Error("bot runtime api unavailable");
          await api.deleteWebhook({ drop_pending_updates: false });
          log.info({ botId }, "bot webhook detached");
        }
      } finally {
        // Even when Telegram detachment fails, the disabled row must not keep
        // serving updates through this process's cached bot instance.
        deps.registry.invalidate(botId);
      }
    },

    async attach(botId) {
      deps.registry.invalidate(botId);
      if (deps.updatesMode === "polling") {
        await deps.polling.start(botId);
      } else {
        await deps.botService.registerRuntimeUpdates(botId);
        deps.registry.invalidate(botId);
        log.info({ botId }, "bot webhook attached");
      }
    },
  };
}
