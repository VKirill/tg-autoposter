import Fastify, { type FastifyInstance } from "fastify";
import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BotRegistry } from "./bot-registry.js";
import type { BotContext } from "./context.js";
import type { UpdateDedupe } from "./update-dedupe.js";
import { registerWebhookRoute } from "./webhook-route.js";
import { TEST_TOKEN, captureLogger, fakeBotInfo } from "./test-helpers.test-support.js";

const BOT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const SECRET = "s".repeat(43);
const HEADER = "x-telegram-bot-api-secret-token";

let server: FastifyInstance | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

function memoryDedupe(): UpdateDedupe {
  const seen = new Set<string>();
  return {
    async isFirst(botId, updateId) {
      const key = `${botId}:${updateId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    },
    async forget(botId, updateId) {
      seen.delete(`${botId}:${updateId}`);
    },
  };
}

function setup(
  options: {
    handler?: (ctx: BotContext) => Promise<void>;
    verify?: boolean;
    handleTimeoutMs?: number;
    enqueue?: (botId: string, update: Update) => Promise<void>;
  } = {},
) {
  const { logger, lines } = captureLogger();
  const bot = new Bot<BotContext>(TEST_TOKEN, { botInfo: fakeBotInfo() });
  bot.api.config.use(async () => ({ ok: true, result: true }) as never);
  const handled = vi.fn(options.handler ?? (async () => undefined));
  bot.use(async (ctx) => handled(ctx));

  const registry: BotRegistry = {
    get: async (botId) => (botId === BOT_ID ? bot : null),
    require: async (botId) => {
      if (botId !== BOT_ID) throw new Error("bot unavailable");
      return bot;
    },
    getApi: async () => null,
    invalidate: () => undefined,
    setInstaller: () => undefined,
    size: () => 1,
  };
  const app = Fastify();
  registerWebhookRoute(app, {
    registry,
    secrets: { verify: async () => options.verify ?? true },
    dedupe: memoryDedupe(),
    logger,
    ...(options.enqueue ? { enqueue: options.enqueue } : {}),
    ...(options.handleTimeoutMs ? { handleTimeoutMs: options.handleTimeoutMs } : {}),
  });
  server = app;
  return { app, handled, lines };
}

function post(
  app: FastifyInstance,
  options: { botId?: string; secret?: string; header?: string; body?: unknown } = {},
) {
  const secret = options.secret ?? SECRET;
  return app.inject({
    method: "POST",
    url: `/webhook/${options.botId ?? BOT_ID}/${secret}`,
    headers: { [HEADER]: options.header ?? secret, "content-type": "application/json" },
    payload: JSON.stringify(
      options.body ?? {
        update_id: 1,
        message: { message_id: 1, date: 0, chat: { id: 1, type: "private" } },
      },
    ),
  });
}

describe("registerWebhookRoute", () => {
  it("handles a valid update once and skips duplicates", async () => {
    const { app, handled } = setup();
    expect((await post(app)).statusCode).toBe(200);
    expect((await post(app)).statusCode).toBe(200);
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a bad bot id", { botId: "not-a-uuid" }, "bad_path"],
    ["a short secret", { secret: "short", header: "short" }, "bad_path"],
    ["a header mismatch", { header: "x".repeat(43) }, "header_mismatch"],
  ])("rejects %s with 401", async (_label, options, reason) => {
    const { app, handled, lines } = setup();
    const response = await post(app, options);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    expect(lines.find((line) => line.msg === "webhook rejected")).toMatchObject({ reason });
    expect(handled).not.toHaveBeenCalled();
  });

  it("rejects an unknown secret with 401", async () => {
    const { app, lines } = setup({ verify: false });
    expect((await post(app)).statusCode).toBe(401);
    expect(lines.find((line) => line.msg === "webhook rejected")).toMatchObject({
      reason: "unknown_secret",
    });
  });

  it("enqueues a valid update without handling it in the HTTP process", async () => {
    const enqueue = vi.fn(async () => undefined);
    const { app, handled } = setup({ enqueue });
    expect((await post(app)).statusCode).toBe(200);
    expect(enqueue).toHaveBeenCalledWith(BOT_ID, expect.objectContaining({ update_id: 1 }));
    expect(handled).not.toHaveBeenCalled();
  });

  it("enqueues a duplicate update only once", async () => {
    const enqueue = vi.fn(async () => undefined);
    const { app } = setup({ enqueue });
    expect((await post(app)).statusCode).toBe(200);
    expect((await post(app)).statusCode).toBe(200);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("accepts a retry after enqueue failure", async () => {
    const enqueue = vi.fn(async () => {
      throw new Error("redis unavailable");
    });
    const { app } = setup({ enqueue });
    expect((await post(app)).statusCode).toBe(500);
    expect((await post(app)).statusCode).toBe(500);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("rejects a body without update_id with 400", async () => {
    const { app } = setup();
    const response = await post(app, { body: { hello: "world" } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "bad_update" });
  });

  it("answers 200 and logs ERROR when the handler throws", async () => {
    const { app, lines } = setup({
      handler: async () => {
        throw new Error("handler broke");
      },
    });
    expect((await post(app)).statusCode).toBe(200);
    expect(lines.find((line) => line.msg === "update handling failed")).toMatchObject({
      level: "error",
      updateId: 1,
    });
  });

  it("answers 200 and logs WARN when the handler is too slow", async () => {
    const { app, lines } = setup({
      handler: () => new Promise((resolve) => setTimeout(resolve, 200)),
      handleTimeoutMs: 50,
    });
    expect((await post(app)).statusCode).toBe(200);
    expect(lines.find((line) => line.msg === "update handling timed out")).toMatchObject({
      level: "warn",
      timeoutMs: 50,
    });
  });

  it("never logs the secret", async () => {
    const { app, lines } = setup({ verify: false });
    await post(app);
    await post(app, { header: "x".repeat(43) });
    expect(JSON.stringify(lines)).not.toContain(SECRET);
  });
});
