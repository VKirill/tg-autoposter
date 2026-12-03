import { describe, expect, it } from "vitest";

import { parseFinanceEntry } from "./finance-entry-parser.js";

describe("parseFinanceEntry", () => {
  it.each([
    ["5000 закупка рекламы", { amountMinor: 500_000, comment: "закупка рекламы" }],
    ["16 500,50 р. донат", { amountMinor: 1_650_050, comment: "донат" }],
    ["16 500.5 руб сервис", { amountMinor: 1_650_050, comment: "сервис" }],
    ["8000₽", { amountMinor: 800_000, comment: null }],
    ["42", { amountMinor: 4200, comment: null }],
    ["5000 р донат", { amountMinor: 500_000, comment: "донат" }],
    ["5000 реклама", { amountMinor: 500_000, comment: "реклама" }],
  ])("parses %j", (input, expected) => {
    expect(parseFinanceEntry(input)).toEqual(expected);
  });

  it.each(["abc", "0", "-5", "", "100000001", "100000000.01", "1 000 000 000 000"])(
    "rejects %j",
    (input) => {
      expect(parseFinanceEntry(input)).toBeNull();
    },
  );

  it("accepts the inclusive upper bound", () => {
    expect(parseFinanceEntry("100000000")).toEqual({ amountMinor: 10_000_000_000, comment: null });
  });

  it("trims the comment to 200 characters", () => {
    const parsed = parseFinanceEntry(`5000 ${"x".repeat(230)}`);
    expect(parsed?.comment).toHaveLength(200);
  });

  it("turns a whitespace-only comment into null", () => {
    expect(parseFinanceEntry("5000   ")).toEqual({ amountMinor: 500_000, comment: null });
  });
});
