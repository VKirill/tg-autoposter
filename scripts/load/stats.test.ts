import { describe, expect, it } from "vitest";

import { percentile, summarize } from "./stats.js";

describe("percentile", () => {
  it("uses nearest rank for p95", () => {
    const values = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(values, 95)).toBe(95);
  });

  it("returns the only value for p50", () => {
    expect(percentile([5], 50)).toBe(5);
  });

  it("throws for empty input", () => {
    expect(() => percentile([], 50)).toThrow("empty");
  });
});

describe("summarize", () => {
  it("summarizes sorted latency copies", () => {
    const result = summarize([30, 10, 20]);
    expect(result).toEqual({ count: 3, p50: 20, p95: 30, p99: 30, max: 30 });
  });
});
