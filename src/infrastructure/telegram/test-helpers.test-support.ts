import type { BotFullInfo } from "grammy/types";

import { createLogger, type Logger } from "../logger/index.js";

/** Logger that keeps parsed JSON lines in memory (unit tests only). */
export function captureLogger(level = "debug"): {
  logger: Logger;
  lines: Record<string, unknown>[];
} {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(JSON.parse(chunk) as Record<string, unknown>);
    },
  };
  return { logger: createLogger({ level, version: "test", destination }), lines };
}

/** Minimal cached `getMe` result so grammY never calls Telegram. */
export function fakeBotInfo(id = 1_000_001, username = "test_bot"): BotFullInfo {
  return {
    id,
    is_bot: true,
    first_name: "Test",
    username,
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  } as BotFullInfo;
}

export const TEST_TOKEN = "1000001:AAEhBOweik6ad9r_QXMENQjcrGbqCr4Kxyz";
