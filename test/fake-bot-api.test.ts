import { GrammyError, InputFile, type Api } from "grammy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApiFactory } from "../src/infrastructure/telegram/index.js";
import { captureLogs } from "./setup/services.js";
import { startFakeBotApi, type FakeBotApi } from "./support/fake-bot-api.js";
import { privateText, tgUser } from "./support/updates.js";

let fake: FakeBotApi;

beforeEach(async () => {
  fake = await startFakeBotApi();
});

afterEach(async () => {
  await fake.close();
});

function api(token: string, retries = 0): Api {
  return createApiFactory({
    apiRoot: fake.url,
    maxRetryAttempts: retries,
    maxDelaySeconds: 5,
  }).createApi(token, captureLogs());
}

describe("fake Bot API", () => {
  it("answers getMe through a real grammY Api", async () => {
    const bot = fake.addBot({ username: "probe_bot", canManageBots: true });
    expect(bot.token).toMatch(/^\d+:[A-Za-z0-9_-]{30,}$/);
    const me = await api(bot.token).getMe();
    expect(me).toMatchObject({ id: bot.id, username: "probe_bot", can_manage_bots: true });
  });

  it("numbers messages per chat and returns one message per album item", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    const client = api(bot.token);
    expect((await client.sendMessage(-100, "a")).message_id).toBe(1);
    expect((await client.sendMessage(-100, "b")).message_id).toBe(2);
    expect((await client.sendMessage(-200, "c")).message_id).toBe(1);
    const album = await client.sendMediaGroup(-100, [
      { type: "photo", media: "p1" },
      { type: "photo", media: "p2" },
      { type: "photo", media: "p3" },
    ]);
    expect(album).toHaveLength(3);
    expect(fake.calls({ method: "sendMessage" })).toHaveLength(3);
  });

  it("retries an injected 429 through auto-retry", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    fake.injectError({
      method: "sendMessage",
      errorCode: 429,
      description: "Too Many Requests: retry after 1",
      retryAfter: 1,
    });
    await expect(api(bot.token, 3).sendMessage(1, "hi")).resolves.toMatchObject({ message_id: 1 });
    expect(fake.calls({ method: "sendMessage" })).toHaveLength(2);
  });

  it("surfaces an injected 403 as GrammyError", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    fake.injectError({
      method: "sendMessage",
      botId: bot.id,
      errorCode: 403,
      description: "Forbidden: bot was blocked by the user",
    });
    const error = await api(bot.token)
      .sendMessage(1, "hi")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GrammyError);
    expect((error as GrammyError).error_code).toBe(403);
  });

  it("rejects revoked tokens and issues new ones", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    const fresh = fake.issueNewToken(bot.id);
    await expect(api(fresh).getMe()).resolves.toMatchObject({ id: bot.id });
    await expect(api(bot.token).getMe()).rejects.toMatchObject({ error_code: 401 });

    const other = fake.addBot({ username: "other_bot" });
    fake.revokeToken(other.token);
    await expect(api(other.token).getMe()).rejects.toMatchObject({ error_code: 401 });
  });

  it("hands out and replaces managed bot tokens", async () => {
    const manager = fake.addBot({ username: "manager_bot", canManageBots: true });
    const managed = fake.addBot({ username: "child_bot", managerBotId: manager.id });
    const client = api(manager.token);
    const token = await client.raw.getManagedBotToken({ user_id: managed.id } as never);
    expect(token).toBe(managed.token);
    const replaced = await client.raw.replaceManagedBotToken({ user_id: managed.id } as never);
    expect(replaced).not.toBe(managed.token);
    await expect(api(managed.token).getMe()).rejects.toMatchObject({ error_code: 401 });
    await expect(api(String(replaced)).getMe()).resolves.toMatchObject({ id: managed.id });
  });

  it("records multipart uploads by file name", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    await api(bot.token).sendDocument(1, new InputFile(Buffer.from("x"), "a.txt"));
    const [call] = fake.calls({ method: "sendDocument" });
    expect(call?.params.document).toMatchObject({ fileName: "a.txt" });
    expect(call?.params.chat_id).toBe(1);
  });

  it("serves queued updates to getUpdates once", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    const update = privateText(tgUser({ id: 5 }), "/start");
    fake.enqueueUpdate(bot.id, update);
    const client = api(bot.token);
    expect(await client.getUpdates({ offset: 0, timeout: 0 })).toEqual([update]);
    expect(await client.getUpdates({ offset: 0, timeout: 0 })).toEqual([]);
  });

  it("serves registered files", async () => {
    const bot = fake.addBot({ username: "probe_bot" });
    fake.addFile("file-1", { filePath: "photos/a.jpg", content: Buffer.from("jpeg") });
    const file = await api(bot.token).getFile("file-1");
    expect(file).toMatchObject({ file_path: "photos/a.jpg", file_size: 4 });
    const response = await fetch(`${fake.url}/file/bot${bot.token}/photos/a.jpg`);
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("jpeg");
  });
});
