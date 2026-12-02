import { describe, expect, it } from "vitest";

import { isValidInn } from "./inn.js";

describe("isValidInn", () => {
  it.each(["7707083893", "500100732259"])("accepts valid INN %s", (value) => {
    expect(isValidInn(value)).toBe(true);
  });

  it("rejects a wrong checksum", () => {
    expect(isValidInn("7707083894")).toBe(false);
  });

  it.each(["123456789", "12345678901", "1234567890123"])("rejects length %d", (value) => {
    expect(isValidInn(value)).toBe(false);
  });

  it.each(["770708389a", "77070 83893", ""])("rejects non-digits %j", (value) => {
    expect(isValidInn(value)).toBe(false);
  });
});
