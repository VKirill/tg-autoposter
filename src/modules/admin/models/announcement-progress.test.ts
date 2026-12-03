import { describe, expect, it } from "vitest";

import { shouldEditProgress } from "./announcement-progress.js";

describe("shouldEditProgress", () => {
  it("does not edit between 0 and 9 percent", () => {
    expect(
      shouldEditProgress({ lastEditAt: 0, lastPercent: 0 }, { now: 10_000, done: 9, total: 100 }),
    ).toBe(false);
  });

  it("edits when crossing ten percent after three seconds", () => {
    expect(
      shouldEditProgress({ lastEditAt: 0, lastPercent: 0 }, { now: 3_000, done: 10, total: 100 }),
    ).toBe(true);
  });

  it("does not edit when crossing ten percent within three seconds", () => {
    expect(
      shouldEditProgress({ lastEditAt: 0, lastPercent: 0 }, { now: 2_999, done: 10, total: 100 }),
    ).toBe(false);
  });

  it("always edits when every recipient is done", () => {
    expect(
      shouldEditProgress({ lastEditAt: 0, lastPercent: 90 }, { now: 100, done: 100, total: 100 }),
    ).toBe(true);
  });
});
