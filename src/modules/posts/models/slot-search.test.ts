import { describe, expect, it } from "vitest";

import { findNextFreeSlot } from "./slot-search.js";

// Wednesday 2026-11-25 10:00 Moscow (07:00Z).
const from = new Date("2026-11-25T07:00:00Z");
const tz = "Europe/Moscow";
const wed = 2;

describe("findNextFreeSlot", () => {
  it("takes the next slot the same day", () => {
    const slots = [
      { weekday: wed, minuteOfDay: 9 * 60 },
      { weekday: wed, minuteOfDay: 12 * 60 },
      { weekday: wed, minuteOfDay: 18 * 60 },
    ];
    expect(findNextFreeSlot(slots, [], from, tz)?.toISOString()).toBe("2026-11-25T09:00:00.000Z");
  });

  it("skips a slot taken within 59 s but not one 61 s away", () => {
    const slots = [
      { weekday: wed, minuteOfDay: 12 * 60 },
      { weekday: wed, minuteOfDay: 18 * 60 },
    ];
    const noon = new Date("2026-11-25T09:00:00Z").getTime();
    expect(findNextFreeSlot(slots, [new Date(noon + 59_000)], from, tz)?.toISOString()).toBe(
      "2026-11-25T15:00:00.000Z",
    );
    expect(findNextFreeSlot(slots, [new Date(noon - 59_000)], from, tz)?.toISOString()).toBe(
      "2026-11-25T15:00:00.000Z",
    );
    expect(findNextFreeSlot(slots, [new Date(noon + 61_000)], from, tz)?.toISOString()).toBe(
      "2026-11-25T09:00:00.000Z",
    );
  });

  it("wraps to next week", () => {
    const slots = [{ weekday: 0, minuteOfDay: 9 * 60 }];
    expect(findNextFreeSlot(slots, [], from, tz)?.toISOString()).toBe("2026-11-30T06:00:00.000Z");
    const today = [{ weekday: wed, minuteOfDay: 9 * 60 }];
    expect(findNextFreeSlot(today, [], from, tz)?.toISOString()).toBe("2026-12-02T06:00:00.000Z");
  });

  it("returns null without slots", () => {
    expect(findNextFreeSlot([], [], from, tz)).toBeNull();
  });

  it("returns null when the horizon is exhausted", () => {
    const slots = [{ weekday: wed, minuteOfDay: 9 * 60 }];
    const taken = [0, 1, 2, 3, 4].map(
      (week) => new Date(Date.parse("2026-12-02T06:00:00Z") + week * 7 * 86_400_000),
    );
    expect(findNextFreeSlot(slots, taken, from, tz, 28)).toBeNull();
    expect(findNextFreeSlot(slots, taken.slice(0, 3), from, tz, 28)?.toISOString()).toBe(
      "2026-12-23T06:00:00.000Z",
    );
  });

  it("uses local time across a DST change in Europe/Berlin", () => {
    // Sunday 2027-03-28: 02:00 → 03:00 (CET +1 → CEST +2).
    const saturday = new Date("2027-03-27T12:00:00Z");
    const slots = [{ weekday: 6, minuteOfDay: 10 * 60 }];
    expect(findNextFreeSlot(slots, [], saturday, "Europe/Berlin")?.toISOString()).toBe(
      "2027-03-28T08:00:00.000Z",
    );
    const inGap = [{ weekday: 6, minuteOfDay: 2 * 60 + 30 }];
    expect(findNextFreeSlot(inGap, [], saturday, "Europe/Berlin")?.toISOString()).toBe(
      "2027-03-28T01:30:00.000Z",
    );
  });
});
