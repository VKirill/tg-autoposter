import { describe, expect, it } from "vitest";

import { isValidTimeZone } from "./time-zone.js";

describe("isValidTimeZone", () => {
  it.each(["Europe/Moscow", "UTC", "America/Argentina/Buenos_Aires", "Europe/Kyiv"])(
    "accepts %s",
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(true);
    },
  );

  it.each(["Mars/Base", "+03:00", "", "moscow"])("rejects %j", (zone) => {
    expect(isValidTimeZone(zone)).toBe(false);
  });
});
