import { describe, expect, it } from "vitest";

import { formatMoney, parseRubles } from "./money.js";

describe("parseRubles", () => {
  it.each([
    ["16 500", 1_650_000],
    ["16 500", 1_650_000],
    ["8000 ₽", 800_000],
    ["8000р.", 800_000],
    ["8000 руб.", 800_000],
    ["8000", 800_000],
  ])("parses %j", (input, expected) => {
    expect(parseRubles(input)).toBe(expected);
  });

  it.each(["-5", "1.5", "", "1234567890", "abc"])("rejects %j", (input) => {
    expect(parseRubles(input)).toBeNull();
  });
});

describe("formatMoney", () => {
  it("formats whole rubles in Russian locale", () => {
    const formatted = formatMoney(800_000, "RUB", "ru");
    expect(formatted).toMatch(/8\s000/u);
    expect(formatted).toContain("₽");
  });

  it("keeps kopecks when present", () => {
    expect(formatMoney(800_050, "RUB", "en")).toContain("8,000.5");
  });
});
