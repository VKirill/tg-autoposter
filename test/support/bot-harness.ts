import { Bot } from "grammy";
import type { Update } from "grammy/types";

import type { I18n } from "../../src/infrastructure/i18n/index.js";
import type { Logger } from "../../src/infrastructure/logger/index.js";
import {
  createContextExtrasMiddleware,
  type BotContext,
  type BotRecordView,
} from "../../src/infrastructure/telegram/index.js";
import type { FakeBot, FakeBotApi } from "./fake-bot-api.js";

export interface TestBot {
  readonly bot: Bot<BotContext>;
  send(update: Update): Promise<void>;
}

/**
 * A grammY bot wired to the fake Bot API with the shared context middleware,
 * so handlers can be tested without webhooks.
 */
export function createTestBot(options: {
  fakeApi: FakeBotApi;
  fakeBot: FakeBot;
  record: BotRecordView;
  i18n: I18n;
  logger: Logger;
  install: (bot: Bot<BotContext>) => void;
}): TestBot {
  const bot = new Bot<BotContext>(options.fakeBot.token, {
    botInfo: options.fakeApi.botInfo(options.fakeBot.id),
    client: { apiRoot: options.fakeApi.url },
  });
  bot.use(
    createContextExtrasMiddleware({
      record: options.record,
      i18n: options.i18n,
      logger: options.logger,
    }),
  );
  options.install(bot);
  return { bot, send: (update) => bot.handleUpdate(update) };
}
