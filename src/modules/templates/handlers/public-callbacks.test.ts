import type { Queue } from "bullmq";
import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { createI18n, LOCALES_DIR, type I18n } from "../../../infrastructure/i18n/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import {
  createContextExtrasMiddleware,
  type BotContext,
  type BotRecordView,
} from "../../../infrastructure/telegram/index.js";
import {
  fakeBotInfo,
  TEST_TOKEN,
} from "../../../infrastructure/telegram/test-helpers.test-support.js";
import type { PostLookup } from "../../posts/index.js";
import { callbackQuery, privateText, tgUser } from "../../../../test/support/updates.js";
import { createMemoryInteractionStore } from "../services/memory-interactions.test-support.js";
import { createInteractionService } from "../services/interaction-service.js";
import { createPublicCallbacksComposer } from "./public-callbacks.js";

const logger = createLogger({ level: "silent", version: "test" });
let i18n: I18n;

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
});

const TENANT_ID = "tenant-1";
const POST_NO = 7;
const CHAT_ID = -1001234567890;
const MESSAGE_ID = 77;

const POST: PostLookup = {
  id: "post-1",
  channelId: "channel-1",
  kind: "regular",
  status: "published",
  messageIds: [MESSAGE_ID],
  editorTelegramUserId: 1,
  noteId: "note-1",
  chatId: CHAT_ID,
  longFormat: "none",
};

const RECORD: BotRecordView = {
  id: "bot-uuid-1",
  tenantId: TENANT_ID,
  telegramBotId: 1_000_001,
  username: "test_bot",
  kind: "token",
};

interface AddCall {
  readonly name: string;
  readonly data: Record<string, unknown>;
  readonly options: { readonly jobId: string; readonly delay: number };
}

function setup(post: PostLookup | null = POST) {
  const memory = createMemoryInteractionStore();
  const interactions = createInteractionService({ store: memory.store, i18n, logger });
  memory.initKeyboard(POST.id, TENANT_ID, CHAT_ID, MESSAGE_ID);
  const findPostByNumber = vi.fn((tenantId: string, postNumber: number) =>
    Promise.resolve(tenantId === TENANT_ID && postNumber === POST_NO ? post : null),
  );
  const attempts: AddCall[] = [];
  const accepted: AddCall[] = [];
  const queue = {
    add(name: string, data: Record<string, unknown>, options: AddCall["options"]) {
      const call = { name, data, options };
      attempts.push(call);
      // BullMQ ignores `add` when the job id already exists; the fake does the same.
      if (!accepted.some((job) => job.options.jobId === options.jobId)) accepted.push(call);
      return Promise.resolve({});
    },
  };
  const composer = createPublicCallbacksComposer({
    posts: { findPostByNumber },
    interactions,
    postLifecycleQueue: queue as unknown as Pick<Queue, "add">,
    logger,
  });
  const bot = new Bot<BotContext>(TEST_TOKEN, { botInfo: fakeBotInfo(1_000_001, "test_bot") });
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: true } as never;
  });
  bot.use(createContextExtrasMiddleware({ record: RECORD, i18n, logger }));
  bot.use(composer);
  return {
    bot,
    calls,
    interactions,
    memory,
    queue: { attempts, accepted },
    send: (update: Update) => bot.handleUpdate(update),
  };
}

function answers(calls: { method: string; payload: Record<string, unknown> }[]) {
  return calls.filter((call) => call.method === "answerCallbackQuery");
}

function click(userId: number, data: string, chatId = CHAT_ID, messageId = MESSAGE_ID): Update {
  return callbackQuery(tgUser({ id: userId, languageCode: "en" }), data, { chatId, messageId });
}

describe("public callbacks", () => {
  it("lets a non-member vote and coalesces three quick clicks into one refresh job", async () => {
    const s = setup();
    s.memory.initCounters(POST.id, TENANT_ID, ["👍", "🔥"]);

    await Promise.all([501, 502, 503].map((userId) => s.send(click(userId, `rx|${POST_NO}|0`))));

    const callbackAnswers = answers(s.calls);
    expect(callbackAnswers).toHaveLength(3);
    expect(callbackAnswers[0]?.payload.text).toBe("Your choice: 👍");
    expect(s.queue.attempts).toHaveLength(3);
    expect(s.queue.accepted).toHaveLength(1);
    expect(s.queue.accepted[0]).toMatchObject({
      name: "reactions-refresh",
      data: {
        postId: POST.id,
        tenantId: TENANT_ID,
        botId: RECORD.id,
        postNumber: POST_NO,
        chatType: "supergroup",
      },
      options: { jobId: `reactions-refresh-${POST.id}`, delay: 2000 },
    });
  });

  it("rejects a click from another chat with the expired-button toast", async () => {
    const s = setup();
    s.memory.initCounters(POST.id, TENANT_ID, ["👍"]);
    await s.send(click(501, `rx|${POST_NO}|0`, -1009999999999, MESSAGE_ID));
    expect(answers(s.calls)[0]?.payload.text).toBe("This button no longer works.");
    expect(s.queue.attempts).toEqual([]);
  });

  it("opens a hidden text of at most 200 UTF-16 units in an alert", async () => {
    const s = setup();
    await s.interactions.setHidden(TENANT_ID, POST.id, "Open", {
      text: "secret continuation",
      entities: [],
    });
    await s.send(click(501, `hd|${POST_NO}|r`));
    expect(answers(s.calls)[0]?.payload).toMatchObject({
      text: "secret continuation",
      show_alert: true,
    });
  });

  it("sends a long hidden text to the bot private chat with the h_<postNo> deep link", async () => {
    const s = setup();
    await s.interactions.setHidden(TENANT_ID, POST.id, "Open", {
      text: "x".repeat(201),
      entities: [],
    });
    await s.send(click(501, `hd|${POST_NO}|r`));
    expect(answers(s.calls)[0]?.payload.url).toBe(`https://t.me/test_bot?start=h_${POST_NO}`);
  });

  it("sends the hidden text with entities on /start h_<postNo> and records the reveal", async () => {
    const s = setup();
    await s.interactions.setHidden(TENANT_ID, POST.id, "Open", {
      text: "bold hidden",
      entities: [{ type: "bold", offset: 0, length: 4 }],
    });
    await s.send(privateText(tgUser({ id: 501, languageCode: "en" }), `/start h_${POST_NO}`));
    const sent = s.calls.find((call) => call.method === "sendMessage");
    expect(sent?.payload).toMatchObject({
      text: "bold hidden",
      entities: [{ type: "bold", offset: 0, length: 4 }],
    });
    expect((await s.interactions.stats(TENANT_ID, POST.id)).hidden).toEqual({
      clicks: 1,
      users: 1,
    });
  });

  it("answers quiz correct, wrong and repeat alerts from the stored first answer", async () => {
    const s = setup();
    await s.interactions.setQuiz(TENANT_ID, POST.id, {
      options: ["A", "B"],
      correctIndex: 1,
      explanation: "because",
    });

    await s.send(click(601, `qz|${POST_NO}|0`));
    await s.send(click(602, `qz|${POST_NO}|1`));
    await s.send(click(601, `qz|${POST_NO}|1`));

    expect(answers(s.calls).map((call) => call.payload.text)).toEqual([
      "❌ Wrong. The answer is: B. because",
      "✅ Correct! because",
      "You already answered: A (wrong)",
    ]);
    expect(answers(s.calls).every((call) => call.payload.show_alert === true)).toBe(true);
  });

  it("answers preview buttons without touching the post guard", async () => {
    const s = setup(null);
    await s.send(click(501, `pv|${POST_NO}|p`, -1, 1));
    expect(answers(s.calls)[0]?.payload.text).toBe("This is a preview");
  });

  it("ignores unrelated callback data", async () => {
    const s = setup();
    await s.send(click(501, "p|7|menu"));
    expect(s.calls).toEqual([]);
  });
});
