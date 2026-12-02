import type { BotRegistry } from "../infrastructure/telegram/index.js";
import type { BotApiProvider } from "../modules/channels/index.js";

/** Lets modules call a tenant bot's API without seeing its token. */
export function createBotApiProvider(registry: BotRegistry): BotApiProvider {
  return async (botId) => {
    const bot = await registry.get(botId);
    return bot
      ? { api: bot.api, telegramBotId: bot.botInfo.id, username: bot.botInfo.username ?? "" }
      : null;
  };
}
