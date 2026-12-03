import { describe, expect, it } from "vitest";

import { FEED_FUTURE_DAYS, FEED_PAST_DAYS, feedWindow } from "./schedule-window.js";

describe("feedWindow", () => {
  it("covers thirty days back and ninety days forward", () => {
    const now = new Date("2026-02-15T12:00:00.000Z");
    const window = feedWindow(now);
    expect(FEED_PAST_DAYS).toBe(30);
    expect(FEED_FUTURE_DAYS).toBe(90);
    expect(window.from.toISOString()).toBe("2026-01-16T12:00:00.000Z");
    expect(window.to.toISOString()).toBe("2026-05-16T12:00:00.000Z");
  });
});
