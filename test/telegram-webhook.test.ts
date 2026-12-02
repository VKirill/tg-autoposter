import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import {
  generateWebhookSecret,
  hashWebhookSecret,
  verifyWebhookSecret,
} from "../src/infrastructure/crypto/index.js";
import { createHttpServer } from "../src/infrastructure/http/index.js";
import { createLogger } from "../src/infrastructure/logger/index.js";
import { closeRedis, createRedisConnection } from "../src/infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createUpdateDedupe,
  registerWebhookRoute,
} from "../src/infrastructure/telegram/index.js";
import { TEST_REDIS_URL, captureLogs } from "./setup/services.js";
import { startFakeBotApi, type FakeBotApi } from "./support/fake-bot-api.js";
import { privateText, tgUser } from "./support/updates.js";

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Setup {
  fake: FakeBotApi;
  server: FastifyInstance;
  baseUrl: string;
  botId: string;
  telegramBotId: number;
  secret: string;
  lines: string[];
}

async function setup(options: { slowMs?: number; handleTimeoutMs?: number } = {}): Promise<Setup> {
  const fake = await startFakeBotApi();
  cleanups.push(() => fake.close());
  const fakeBot = fake.addBot({ username: "hook_bot" });
  const botId = randomUUID();
  const secret = generateWebhookSecret();
  const secretHash = hashWebhookSecret(secret);

  const logger = captureLogs();
  // A second logger whose lines the test can inspect.
  const lines: string[] = [];
  const hooks = createLogger({
    level: "debug",
    version: "test",
    destination: { write: (chunk: string) => void lines.push(chunk) },
  });

  const redis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
  cleanups.push(() => closeRedis(redis));

  const registry = createBotRegistry({
    provider: {
      load: async (id) =>
        id === botId
          ? {
              token: fakeBot.token,
              botInfo: fake.botInfo(fakeBot.id),
              record: {
                id: botId,
                tenantId: randomUUID(),
                telegramBotId: fakeBot.id,
                username: fakeBot.username,
                kind: "token",
              },
            }
          : null,
    },
    apiFactory: createApiFactory({ apiRoot: fake.url, maxRetryAttempts: 0, maxDelaySeconds: 1 }),
    logger,
  });
  registry.setInstaller((bot) => {
    bot.command("ping", async (ctx) => {
      if (options.slowMs) await new Promise((resolve) => setTimeout(resolve, options.slowMs));
      await ctx.reply("pong");
    });
  });

  const server = createHttpServer({
    logger,
    version: "test",
    exposeErrorDetails: false,
    readinessChecks: [],
  });
  registerWebhookRoute(server, {
    registry,
    secrets: {
      verify: async (id, candidate) => id === botId && verifyWebhookSecret(candidate, secretHash),
    },
    dedupe: createUpdateDedupe(redis, logger),
    logger: hooks,
    ...(options.handleTimeoutMs ? { handleTimeoutMs: options.handleTimeoutMs } : {}),
  });
  const baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });
  cleanups.push(() => server.close());

  await fetch(`${fake.url}/bot${fakeBot.token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${baseUrl}/webhook/${botId}/${secret}`, secret_token: secret }),
  });
  fake.clearCalls();
  return { fake, server, baseUrl, botId, telegramBotId: fakeBot.id, secret, lines };
}

function postRaw(baseUrl: string, path: string, header: string, body: unknown) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": header },
    body: JSON.stringify(body),
  });
}

describe("webhook over HTTP", () => {
  it("handles a valid delivery and replies through the fake API", async () => {
    const s = await setup();
    const response = await s.fake.deliverWebhook(
      s.telegramBotId,
      privateText(tgUser({ id: 9 }), "/ping"),
      {
        baseUrl: s.baseUrl,
      },
    );
    expect(response.status).toBe(200);
    const sends = s.fake.calls({ method: "sendMessage" });
    expect(sends).toHaveLength(1);
    expect(sends[0]?.params).toMatchObject({ chat_id: 9, text: "pong" });
  });

  it("rejects a wrong path secret, a header mismatch and an unknown bot", async () => {
    const s = await setup();
    const update = privateText(tgUser({ id: 9 }), "/ping");
    const other = generateWebhookSecret();
    expect((await postRaw(s.baseUrl, `/webhook/${s.botId}/${other}`, other, update)).status).toBe(
      401,
    );
    expect(
      (await postRaw(s.baseUrl, `/webhook/${s.botId}/${s.secret}`, other, update)).status,
    ).toBe(401);
    expect(
      (await postRaw(s.baseUrl, `/webhook/${randomUUID()}/${s.secret}`, s.secret, update)).status,
    ).toBe(401);
    expect(s.fake.calls({ method: "sendMessage" })).toHaveLength(0);
  });

  it("handles a re-delivered update once", async () => {
    const s = await setup();
    const update = privateText(tgUser({ id: 9 }), "/ping");
    await s.fake.deliverWebhook(s.telegramBotId, update, { baseUrl: s.baseUrl });
    await s.fake.deliverWebhook(s.telegramBotId, update, { baseUrl: s.baseUrl });
    expect(s.fake.calls({ method: "sendMessage" })).toHaveLength(1);
  });

  it("answers 200 when the handler is slower than the timeout", async () => {
    const s = await setup({ slowMs: 400, handleTimeoutMs: 100 });
    const response = await s.fake.deliverWebhook(
      s.telegramBotId,
      privateText(tgUser({ id: 9 }), "/ping"),
      {
        baseUrl: s.baseUrl,
      },
    );
    expect(response.status).toBe(200);
    expect(s.lines.some((line) => line.includes("update handling timed out"))).toBe(true);
    expect(s.lines.join("\n")).not.toContain(s.secret);
  });
});
