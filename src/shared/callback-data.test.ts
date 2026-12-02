import { describe, expect, it } from "vitest";

import { encodeCallbackData, parseCallbackData } from "./callback-data.js";

describe("callback data", () => {
  it("round-trips prefix, short id and arg", () => {
    const data = encodeCallbackData("ch", 12, "tz.3");
    expect(data).toBe("ch|12|tz.3");
    expect(parseCallbackData(data)).toEqual({ prefix: "ch", shortId: "12", arg: "tz.3" });
  });

  it("keeps an empty arg", () => {
    expect(parseCallbackData(encodeCallbackData("ch", 1))).toEqual({
      prefix: "ch",
      shortId: "1",
      arg: "",
    });
  });

  it("throws on a payload over 64 bytes", () => {
    expect(() => encodeCallbackData("ch", 1, "x".repeat(60))).toThrow("callback data too long");
    expect(() => encodeCallbackData("ch", 1, "x".repeat(59))).not.toThrow();
  });

  it("throws when a part contains the separator", () => {
    expect(() => encodeCallbackData("ch", "1|2")).toThrow("callback part contains |");
  });

  it.each(["", "ch", "ch|1", "ch|1|a|b", "|1|a", "ch||a"])("rejects %j", (data) => {
    expect(parseCallbackData(data)).toBeNull();
  });
});
