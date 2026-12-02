import { describe, expect, it } from "vitest";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import { createMemoryInteractionStore } from "../repositories/memory-interaction-store.test-support.js";
import { createInteractionService } from "./interaction-service.js";

const logger = createLogger({ level: "silent", version: "test" });
const i18n = {
  locales: ["ru", "en"],
  defaultLocale: "ru",
  t: (_locale: string, key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key,
} as unknown as I18n;

function setup() {
  const memory = createMemoryInteractionStore();
  const service = createInteractionService({ store: memory.store, i18n, logger });
  return { memory, service };
}

describe("interaction service: reactions", () => {
  it("adds a new vote, withdraws it on the same emoji and moves it to another", async () => {
    const { memory, service } = setup();
    memory.initCounters("p1", "t1", ["👍", "🔥"]);

    const first = await service.vote("t1", "p1", 10, 0);
    expect(first).toEqual({ ok: true, value: { emoji: "👍", active: true } });
    expect(memory.counts("p1")).toEqual([1, 0]);

    const moved = await service.vote("t1", "p1", 10, 1);
    expect(moved).toEqual({ ok: true, value: { emoji: "🔥", active: true } });
    expect(memory.counts("p1")).toEqual([0, 1]);

    const withdrawn = await service.vote("t1", "p1", 10, 1);
    expect(withdrawn).toEqual({ ok: true, value: { emoji: "🔥", active: false } });
    expect(memory.counts("p1")).toEqual([0, 0]);
  });

  it("counts votes of different users separately, also when they arrive together", async () => {
    const { memory, service } = setup();
    memory.initCounters("p1", "t1", ["👍"]);
    await Promise.all([10, 11, 12].map((user) => service.vote("t1", "p1", user, 0)));
    expect(memory.counts("p1")).toEqual([3]);
  });

  it("rejects an index past the emoji list and a post without counters", async () => {
    const { memory, service } = setup();
    memory.initCounters("p1", "t1", ["👍"]);
    expect(await service.vote("t1", "p1", 10, 1)).toEqual({ ok: false, error: "expired" });
    expect(await service.vote("t1", "p2", 10, 0)).toEqual({ ok: false, error: "not_ready" });
  });

  it("treats counters of another tenant as missing", async () => {
    const { memory, service } = setup();
    memory.initCounters("p1", "t2", ["👍"]);
    expect(await service.vote("t1", "p1", 10, 0)).toEqual({ ok: false, error: "not_ready" });
    expect(memory.counts("p1")).toEqual([0]);
  });
});

describe("interaction service: hidden text", () => {
  it("returns a short text for the alert and counts clicks and people", async () => {
    const { service } = setup();
    await service.setHidden("t1", "p1", "Open", { text: "secret", entities: [] });
    const revealed = await service.reveal("t1", "p1", 10);
    expect(revealed).toEqual({ ok: true, value: { text: "secret", entities: [], short: true } });
    await service.reveal("t1", "p1", 10);
    await service.reveal("t1", "p1", 11);
    expect((await service.stats("t1", "p1")).hidden).toEqual({ clicks: 3, users: 2 });
  });

  it("marks a text over 200 UTF-16 units as long", async () => {
    const { service } = setup();
    await service.setHidden("t1", "p1", "Open", { text: "a".repeat(201), entities: [] });
    const revealed = await service.reveal("t1", "p1", 10);
    expect(revealed.ok && revealed.value.short).toBe(false);
  });

  it("reports a missing hidden text", async () => {
    const { service } = setup();
    expect(await service.reveal("t1", "p1", 10)).toEqual({ ok: false, error: "missing" });
  });
});

describe("interaction service: quiz", () => {
  it("stores the first answer and returns it on a repeat", async () => {
    const { service } = setup();
    await service.setQuiz("t1", "p1", {
      options: ["A", "B", "C"],
      correctIndex: 1,
      explanation: "because",
    });
    const first = await service.answer("t1", "p1", 10, 0);
    expect(first).toEqual({
      ok: true,
      value: {
        first: true,
        chosen: 0,
        chosenText: "A",
        correct: false,
        correctText: "B",
        explanation: "because",
      },
    });
    const repeat = await service.answer("t1", "p1", 10, 1);
    expect(repeat.ok && repeat.value).toMatchObject({ first: false, chosen: 0, correct: false });

    await service.answer("t1", "p1", 11, 1);
    expect((await service.stats("t1", "p1")).quiz).toEqual({
      total: 2,
      correct: 1,
      perOption: [1, 1, 0],
    });
  });

  it("rejects an option past the list and a post without a quiz", async () => {
    const { service } = setup();
    await service.setQuiz("t1", "p1", { options: ["A", "B"], correctIndex: 0, explanation: null });
    expect(await service.answer("t1", "p1", 10, 2)).toEqual({ ok: false, error: "expired" });
    expect(await service.answer("t1", "p2", 10, 0)).toEqual({ ok: false, error: "missing" });
  });

  it("refuses a quiz with one option or a wrong correct index", async () => {
    const { service } = setup();
    expect(
      await service.setQuiz("t1", "p1", { options: ["A"], correctIndex: 0, explanation: null }),
    ).toEqual({ ok: false, error: "quiz_invalid" });
    expect(
      await service.setQuiz("t1", "p1", {
        options: ["A", "B"],
        correctIndex: 2,
        explanation: null,
      }),
    ).toEqual({ ok: false, error: "quiz_invalid" });
  });
});

describe("interaction service: rendering helpers", () => {
  it("passes the hidden button and quiz options to the renderer", async () => {
    const { service } = setup();
    expect(await service.extras("t1", "p1")).toEqual({});
    await service.setHidden("t1", "p1", "Open", { text: "x", entities: [] });
    await service.setQuiz("t1", "p1", { options: ["A", "B"], correctIndex: 0, explanation: null });
    expect(await service.extras("t1", "p1")).toEqual({
      hidden: { buttonText: "Open" },
      quiz: { options: ["A", "B"] },
    });
  });

  it("offers setup rows for drafts and only existing data for published posts", async () => {
    const { service } = setup();
    const base = { tenantId: "t1", postId: "p1", postNumber: 7, locale: "ru" };
    const draftRows = await service.menuRows({ ...base, status: "draft" });
    expect(draftRows.flat().map((b) => ("callback_data" in b ? b.callback_data : ""))).toEqual([
      "ht|7|m",
      "qs|7|m",
    ]);
    expect(await service.menuRows({ ...base, status: "published" })).toEqual([]);
    await service.setQuiz("t1", "p1", { options: ["A", "B"], correctIndex: 0, explanation: null });
    const publishedRows = await service.menuRows({ ...base, status: "published" });
    expect(publishedRows.flat().map((b) => ("callback_data" in b ? b.callback_data : ""))).toEqual([
      "qs|7|m",
    ]);
  });

  it("adds statistics lines to the post card", async () => {
    const { memory, service } = setup();
    memory.initCounters("p1", "t1", ["👍"]);
    await service.vote("t1", "p1", 10, 0);
    await service.setQuiz("t1", "p1", { options: ["A", "B"], correctIndex: 0, explanation: null });
    await service.answer("t1", "p1", 10, 0);
    const lines = await service.cardLines({ tenantId: "t1", postId: "p1", locale: "ru" });
    expect(lines).toEqual([
      'templates-card-reactions {"list":"👍 1"}',
      'templates-card-quiz {"total":1,"correctPercent":100}',
      'templates-card-quiz-option {"index":1,"option":"A","count":1}',
      'templates-card-quiz-option {"index":2,"option":"B","count":0}',
    ]);
  });
});
