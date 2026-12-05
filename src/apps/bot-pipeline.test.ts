import { Bot, Composer, type MiddlewareFn } from "grammy";
import type { Update } from "grammy/types";
import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";

import type { I18n } from "../infrastructure/i18n/index.js";
import type { BotContext, BotRecordView } from "../infrastructure/telegram/index.js";
import {
  TEST_TOKEN,
  captureLogger,
  fakeBotInfo,
} from "../infrastructure/telegram/test-helpers.test-support.js";
import { DomainError } from "../shared/index.js";
import { createBotPipeline } from "./bot-pipeline.js";

const i18n: I18n = {
  locales: ["ru", "en"],
  defaultLocale: "en",
  t: (locale, key) => `${locale}:${key}`,
  has: () => true,
  negotiate: () => "en",
  keys: () => [],
};

/** Conversations read their state on every update; nothing is ever stored. */
const redis = {
  get: async () => null,
  set: async () => "OK",
  del: async () => 0,
} as unknown as Redis;

const USER = { id: 42, is_bot: false, first_name: "Ann" };

function record(kind: BotRecordView["kind"]): BotRecordView {
  return {
    id: "bot-uuid-1",
    tenantId: "tenant-uuid-1",
    telegramBotId: 1_000_001,
    username: "test_bot",
    kind,
  };
}

function marker(order: string[], name: string): MiddlewareFn<BotContext> {
  return async (_ctx, next) => {
    order.push(name);
    await next();
  };
}

function composerMarker(order: string[], name: string): Composer<BotContext> {
  return new Composer<BotContext>(marker(order, name));
}

function setup(kind: BotRecordView["kind"], failing?: MiddlewareFn<BotContext>) {
  const order: string[] = [];
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  const { logger, lines } = captureLogger();
  const tenants = {
    userMiddleware: marker(order, "user"),
    onboardingComposer: composerMarker(order, "onboarding"),
    preAccessComposer: composerMarker(order, "pre-access"),
    accessMiddleware: marker(order, "access"),
    composer: composerMarker(order, "tenants"),
  };
  const module = new Composer<BotContext>(marker(order, "module"));
  if (failing) module.use(failing);

  const bot = new Bot<BotContext>(TEST_TOKEN, { botInfo: fakeBotInfo() });
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: true } as never;
  });
  createBotPipeline({
    i18n,
    logger,
    redis,
    tenants,
    publicComposers: [composerMarker(order, "public")],
    moduleComposers: [module],
    resetWaitingStates: async () => false,
    openMainMenu: async () => undefined,
  }).install(bot, record(kind));
  return { bot, order, calls, lines };
}

function privateMessage(text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 5,
      date: 0,
      chat: { id: USER.id, type: "private", first_name: "Ann" },
      from: USER,
      text,
    },
  } as Update;
}

describe("bot pipeline", () => {
  it("runs the documented order; onboarding only on the primary bot", async () => {
    const primary = setup("primary");
    await primary.bot.handleUpdate(privateMessage("hi"));
    expect(primary.order).toEqual([
      "user",
      "onboarding",
      "pre-access",
      "public",
      "access",
      "tenants",
      "module",
    ]);

    const tenant = setup("token");
    await tenant.bot.handleUpdate(privateMessage("hi"));
    expect(tenant.order).toEqual(["user", "pre-access", "public", "access", "tenants", "module"]);
  });

  it("answers a DomainError with its localized message", async () => {
    const { bot, calls, lines } = setup("token", () => {
      throw new DomainError("bot_not_found", "tenants-error-bot-not-found");
    });
    await bot.handleUpdate(privateMessage("hi"));
    expect(calls).toEqual([
      {
        method: "sendMessage",
        payload: expect.objectContaining({ text: "en:tenants-error-bot-not-found" }),
      },
    ]);
    expect(
      lines.some((line) => line.msg === "update rejected" && line.code === "bot_not_found"),
    ).toBe(true);
  });

  it("answers a failed callback with the generic text and logs ERROR with botId", async () => {
    const { bot, calls, lines } = setup("token", () => {
      throw new Error("boom");
    });
    await bot.handleUpdate({
      update_id: 2,
      callback_query: {
        id: "cbq-1",
        from: USER,
        chat_instance: "x",
        data: "x|y",
        message: {
          message_id: 7,
          date: 0,
          chat: { id: USER.id, type: "private", first_name: "Ann" },
          text: "menu",
        },
      },
    } as Update);
    expect(calls).toEqual([
      {
        method: "answerCallbackQuery",
        payload: expect.objectContaining({ text: "en:common-error-generic" }),
      },
    ]);
    const error = lines.find((line) => line.msg === "update handler failed");
    expect(error?.level).toBe("error");
    expect(error?.botId).toBe("bot-uuid-1");
    expect(error?.updateId).toBe(2);
  });

  it("sends the generic text to the chat when the callback was answered before the failure", async () => {
    const { bot, calls } = setup("token", async (ctx) => {
      await ctx.answerCallbackQuery();
      throw new Error("Bad Request: USER_RIGHTS_MISSING");
    });
    await bot.handleUpdate({
      update_id: 4,
      callback_query: {
        id: "cbq-2",
        from: USER,
        chat_instance: "x",
        data: "ch|0|addc",
        message: {
          message_id: 7,
          date: 0,
          chat: { id: USER.id, type: "private", first_name: "Ann" },
          text: "menu",
        },
      },
    } as Update);
    expect(calls.map((call) => call.method)).toEqual(["answerCallbackQuery", "sendMessage"]);
    expect(calls[1]?.payload).toEqual(
      expect.objectContaining({ chat_id: USER.id, text: "en:common-error-generic" }),
    );
  });

  it("does not reply in a group", async () => {
    const { bot, calls } = setup("token", () => {
      throw new Error("boom");
    });
    await bot.handleUpdate({
      update_id: 3,
      message: {
        message_id: 9,
        date: 0,
        chat: { id: -100, type: "supergroup", title: "Team" },
        from: USER,
        text: "hi",
      },
    } as Update);
    expect(calls).toEqual([]);
  });
});
