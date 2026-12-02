import { describe, expect, it } from "vitest";

import { COMMON_TIMEZONES, formatUtcOffset, isValidTimeZone } from "./timezones.js";

describe("time zones", () => {
  it.each(COMMON_TIMEZONES)("%s is valid", (zone) => {
    expect(isValidTimeZone(zone)).toBe(true);
  });

  it("rejects unknown zones and accepts UTC", () => {
    expect(isValidTimeZone("Mars/Base")).toBe(false);
    expect(isValidTimeZone("UTC")).toBe(true);
  });

  it("formats offsets", () => {
    const at = new Date("2026-07-01T00:00:00Z");
    expect(formatUtcOffset("Europe/Moscow", at)).toBe("UTC+3");
    expect(formatUtcOffset("UTC", at)).toBe("UTC");
    expect(formatUtcOffset("America/New_York", at)).toBe("UTC-4");
  });
});
