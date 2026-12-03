import { describe, expect, it } from "vitest";

import {
  canTransition,
  classifySendError,
  PROGRESS_MIN_INTERVAL_MS,
  shouldEditProgress,
  type BroadcastStatus,
} from "./broadcast.js";

describe("canTransition", () => {
  const allowed: readonly (readonly [BroadcastStatus, BroadcastStatus])[] = [
    ["draft", "scheduled"],
    ["draft", "cancelled"],
    ["scheduled", "sending"],
    ["scheduled", "cancelled"],
    ["sending", "done"],
    ["sending", "cancelled"],
    ["sending", "failed"],
  ];

  it.each(allowed)("allows %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  const statuses: readonly BroadcastStatus[] = [
    "draft",
    "scheduled",
    "sending",
    "done",
    "cancelled",
    "failed",
  ];
  const forbidden = statuses.flatMap((from) =>
    statuses
      .filter((to) => !allowed.some(([a, b]) => a === from && b === to))
      .map((to) => [from, to] as const),
  );

  it.each(forbidden)("forbids %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });
});

describe("shouldEditProgress", () => {
  it("emits at most 11 edits for 1000 users processed one at a time 3 s apart", () => {
    let edits = 0;
    let lastPercentStep = 0;
    let lastEditAt = 0;
    for (let processed = 1; processed <= 1000; processed += 1) {
      const now = processed * 3_000;
      const decision = shouldEditProgress({
        total: 1000,
        processed,
        lastPercentStep,
        lastEditAt,
        now,
      });
      if (!decision.edit) continue;
      edits += 1;
      lastPercentStep = decision.percentStep;
      lastEditAt = now;
    }
    expect(edits).toBeLessThanOrEqual(11);
    expect(edits).toBeGreaterThan(0);
  });

  it("does not edit at a new percent step when less than 3 s passed since the last edit", () => {
    const decision = shouldEditProgress({
      total: 1000,
      processed: 100,
      lastPercentStep: 0,
      lastEditAt: 10_000,
      now: 10_000 + PROGRESS_MIN_INTERVAL_MS - 1,
    });
    expect(decision).toEqual({ edit: false, percentStep: 10 });
  });

  it("edits at a new percent step once 3 s passed", () => {
    const decision = shouldEditProgress({
      total: 1000,
      processed: 100,
      lastPercentStep: 0,
      lastEditAt: 10_000,
      now: 13_000,
    });
    expect(decision).toEqual({ edit: true, percentStep: 10 });
  });

  it("emits no edits for calls 1 s apart before the next percent step", () => {
    const startedAt = 100_000;
    for (let processed = 101; processed < 200; processed += 1) {
      const decision = shouldEditProgress({
        total: 1000,
        processed,
        lastPercentStep: 10,
        lastEditAt: startedAt,
        now: startedAt + (processed - 100) * 1_000,
      });
      expect(decision.edit).toBe(false);
    }
  });

  it("always edits when the last user is processed", () => {
    const decision = shouldEditProgress({
      total: 10,
      processed: 10,
      lastPercentStep: 100,
      lastEditAt: 1_000,
      now: 1_001,
    });
    expect(decision.edit).toBe(true);
    expect(decision.percentStep).toBe(100);
  });
});

describe("classifySendError", () => {
  it("classifies a block as blocked", () => {
    expect(
      classifySendError({ errorCode: 403, description: "Forbidden: bot was blocked by the user" }),
    ).toBe("blocked");
  });

  it("classifies a missing chat as unreachable", () => {
    expect(classifySendError({ errorCode: 400, description: "Bad Request: chat not found" })).toBe(
      "unreachable",
    );
    expect(classifySendError({ errorCode: 400, description: "Bad Request: PEER_ID_INVALID" })).toBe(
      "unreachable",
    );
  });

  it("classifies 429 as rate limited", () => {
    expect(
      classifySendError({ errorCode: 429, description: "Too Many Requests", retryAfter: 7 }),
    ).toBe("rate_limited");
  });

  it("classifies another 400 as failed", () => {
    expect(
      classifySendError({ errorCode: 400, description: "Bad Request: message is empty" }),
    ).toBe("failed");
  });

  it("classifies a 5xx answer as retry", () => {
    expect(classifySendError({ errorCode: 502, description: "Bad Gateway" })).toBe("retry");
  });
});
