import { describe, expect, it, vi } from "vitest";

import { createApiFactory } from "./api-factory.js";
import { createBotRegistry, type BotCredentials } from "./bot-registry.js";
import type { BotRecordView } from "./context.js";
import { TEST_TOKEN, captureLogger, fakeBotInfo } from "./test-helpers.test-support.js";

const apiFactory = createApiFactory({
  apiRoot: "https://api.telegram.org",
  maxRetryAttempts: 0,
  maxDelaySeconds: 1,
});

function record(id: string): BotRecordView {
  return {
    id,
    tenantId: "tenant-1",
    telegramBotId: 1_000_001,
    username: "test_bot",
    kind: "token",
  };
}

function setup(options: { maxSize?: number; missing?: Set<string> } = {}) {
  const { logger, lines } = captureLogger();
  const load = vi.fn(async (botId: string): Promise<BotCredentials | null> => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (options.missing?.has(botId)) return null;
    return { token: TEST_TOKEN, botInfo: fakeBotInfo(), record: record(botId) };
  });
  const registry = createBotRegistry({
    provider: { load },
    apiFactory,
    logger,
    ...(options.maxSize ? { maxSize: options.maxSize } : {}),
  });
  return { registry, load, lines };
}

describe("createBotRegistry", () => {
  it("shares one load between concurrent gets and caches the bot", async () => {
    const { registry, load } = setup();
    const [a, b] = await Promise.all([registry.get("bot-a"), registry.get("bot-a")]);
    expect(a).toBe(b);
    expect(await registry.get("bot-a")).toBe(a);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a?.botInfo.username).toBe("test_bot");
  });

  it("evicts the least recently used bot", async () => {
    const { registry, load } = setup({ maxSize: 2 });
    await registry.get("a");
    await registry.get("b");
    await registry.get("a");
    await registry.get("c");
    expect(registry.size()).toBe(2);
    await registry.get("a");
    expect(load).toHaveBeenCalledTimes(3);
    await registry.get("b");
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("reloads after invalidate and does not cache missing bots", async () => {
    const { registry, load } = setup({ missing: new Set(["gone"]) });
    await registry.get("a");
    registry.invalidate("a");
    await registry.get("a");
    expect(load).toHaveBeenCalledTimes(2);

    expect(await registry.get("gone")).toBeNull();
    expect(await registry.get("gone")).toBeNull();
    expect(await registry.getApi("gone")).toBeNull();
    expect(load).toHaveBeenCalledTimes(5);
  });

  it("require reloads credentials instead of using a stale cached bot", async () => {
    const missing = new Set<string>();
    const { registry, load } = setup({ missing });
    const cached = await registry.get("a");
    expect(cached).not.toBeNull();
    missing.add("a");
    await expect(registry.require("a")).rejects.toMatchObject({ botId: "a" });
    missing.delete("a");
    const fresh = await registry.require("a");
    expect(fresh).not.toBe(cached);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("calls the installer once per build with the record", async () => {
    const { registry } = setup();
    const installer = vi.fn();
    registry.setInstaller(installer);
    const bot = await registry.get("a");
    await registry.get("a");
    expect(installer).toHaveBeenCalledTimes(1);
    expect(installer).toHaveBeenCalledWith(bot, record("a"));
  });

  it("refuses a late installer and never logs the token", async () => {
    const { registry, lines } = setup();
    await registry.get("a");
    expect(() => registry.setInstaller(vi.fn())).toThrow(
      "installer must be set before bots are loaded",
    );
    expect(JSON.stringify(lines)).not.toContain(TEST_TOKEN);
  });
});
