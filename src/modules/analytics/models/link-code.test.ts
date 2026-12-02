import { describe, expect, it } from "vitest";

import { newLinkCode } from "./link-code.js";

describe("newLinkCode", () => {
  it("generates 10 000 codes of 8 alphanumeric chars", () => {
    for (let index = 0; index < 10_000; index += 1) {
      expect(newLinkCode()).toMatch(/^[0-9A-Za-z]{8}$/);
    }
  });

  it("maps a deterministic byte stream to the expected code", () => {
    // Bytes 0..7 map to alphabet indexes 0..7: a, b, c, d, e, f, g, h.
    const random = (size: number) => Buffer.from(Array.from({ length: size }, (_, i) => i % 8));
    expect(newLinkCode(random)).toBe("abcdefgh");
  });

  it("rejects bytes at or above 248 (no modulo bias)", () => {
    let calls = 0;
    const random = (size: number) => {
      calls += 1;
      // First batch all rejected, second batch zeros.
      return calls === 1 ? Buffer.alloc(size, 255) : Buffer.alloc(size, 0);
    };
    expect(newLinkCode(random)).toBe("aaaaaaaa");
    expect(calls).toBe(2);
  });
});
