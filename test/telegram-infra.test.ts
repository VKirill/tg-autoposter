import { randomUUID } from "node:crypto";

import type { Redis } from "ioredis";
import { afterEach, describe, expect, it } from "vitest";

import { closeRedis, createRedisConnection } from "../src/infrastructure/queue/index.js";
import {
  conversationStorageFor,
  createPendingInputStore,
  createUpdateDedupe,
  type BotContext,
} from "../src/infrastructure/telegram/index.js";
import { TEST_REDIS_URL, captureLogs } from "./setup/services.js";

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function redis(): Redis {
  const client = createRedisConnection({
    url: TEST_REDIS_URL,
    logger: captureLogs(),
    role: "queue",
  });
  cleanups.push(() => closeRedis(client));
  return client;
}

describe("update dedupe", () => {
  it("accepts an update once per bot and expires the marker after a day", async () => {
    const client = redis();
    const dedupe = createUpdateDedupe(client, captureLogs());
    const botId = randomUUID();

    expect(await dedupe.isFirst(botId, 7)).toBe(true);
    expect(await dedupe.isFirst(botId, 7)).toBe(false);
    expect(await dedupe.isFirst(randomUUID(), 7)).toBe(true);

    await dedupe.forget(botId, 7);
    expect(await dedupe.isFirst(botId, 7)).toBe(true);

    const ttl = await client.ttl(`tg:upd:${botId}:7`);
    expect(ttl).toBeGreaterThan(86_300);
    expect(ttl).toBeLessThanOrEqual(86_400);
  });
});

describe("conversation storage", () => {
  it("writes, reads and deletes state under tg:conv:<botId>:<chatId>", async () => {
    const client = redis();
    const botId = randomUUID();
    const storage = conversationStorageFor<{ step: number }>(client, botId);
    const key = storage.getStorageKey?.({ chatId: 42 } as BotContext);
    expect(key).toBe("42");

    const state = { version: [1, 1] as never, state: { step: 3 } };
    await storage.adapter.write("42", state);
    expect(await client.exists(`tg:conv:${botId}:42`)).toBe(1);
    expect(await storage.adapter.read("42")).toEqual(state);
    await storage.adapter.delete("42");
    expect(await storage.adapter.read("42")).toBeUndefined();
  });
});

describe("pending input", () => {
  it("peeks, takes once and expires after ten minutes", async () => {
    const client = redis();
    const store = createPendingInputStore(client);
    const botId = randomUUID();

    await store.set(botId, 5, { kind: "token-paste", ref: "abc" });
    expect(await store.peek(botId, 5)).toMatchObject({ kind: "token-paste", ref: "abc" });
    const ttl = await client.ttl(`tg:await:${botId}:5`);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);

    expect(await store.take(botId, 5)).toMatchObject({ kind: "token-paste" });
    expect(await store.take(botId, 5)).toBeNull();

    await store.set(botId, 5, { kind: "x" });
    await store.clear(botId, 5);
    expect(await store.peek(botId, 5)).toBeNull();
  });
});
