import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";

import { CALLBACK_DATA_MAX_BYTES, encodeCallbackData } from "../../../shared/index.js";
import {
  calendarMonth,
  dayStrip,
  encodePickerArg,
  hourCells,
  initialPickerState,
  minuteCells,
  normalizeState,
  parsePickerArg,
  pickerBounds,
  resolveInstant,
  type PickerState,
} from "./time-picker.js";

const MOSCOW = "Europe/Moscow";
const NEW_YORK = "America/New_York";

function msAt(iso: string): number {
  const dt = DateTime.fromISO(iso);
  if (!dt.isValid) throw new Error(`Invalid ISO timestamp: ${iso}`);
  return dt.toMillis();
}

describe("encodePickerArg / parsePickerArg", () => {
  it("round-trips hours view with null and numeric hour", () => {
    const nullHour: PickerState = {
      date: "20261204",
      hour: null,
      minute: 0,
      view: "hours",
    };
    const encodedNull = encodePickerArg(nullHour);
    expect(encodedNull).toBe("k.20261204.xx.00.h");
    expect(parsePickerArg(encodedNull)).toEqual(nullHour);

    const withHour: PickerState = {
      date: "20261204",
      hour: 14,
      minute: 35,
      view: "hours",
    };
    const encodedHour = encodePickerArg(withHour);
    expect(encodedHour).toBe("k.20261204.14.35.h");
    expect(parsePickerArg(encodedHour)).toEqual(withHour);
  });

  it("round-trips minutes view", () => {
    const state: PickerState = {
      date: "20261204",
      hour: 9,
      minute: 5,
      view: "minutes",
    };
    const encoded = encodePickerArg(state);
    expect(encoded).toBe("k.20261204.09.05.m");
    expect(parsePickerArg(encoded)).toEqual(state);
  });

  it("round-trips calendar view", () => {
    const state: PickerState = {
      date: "20261204",
      hour: 23,
      minute: 55,
      view: "calendar",
      month: "202701",
    };
    const encoded = encodePickerArg(state);
    expect(encoded).toBe("kc.202701.20261204.23.55");
    expect(parsePickerArg(encoded)).toEqual(state);
  });

  it.each([
    "",
    "k.20260230.12.00.h",
    "kc.202613.20261204.12.00",
    "k.20261204.24.00.h",
    "k.20261204.12.60.h",
    "k.20261204.12.00.x",
    "k.20261204.12.00",
    "k.20261204.12.00.h.extra",
    "k.2026120a.12.00.h",
    "k.20261204.ab.00.h",
    "k.20261204.12.cd.h",
    "kc.2026ab.20261204.12.00",
    "z.20261204.12.00.h",
  ])("returns null for malformed arg %j", (arg) => {
    expect(parsePickerArg(arg)).toBeNull();
  });
});

describe("callback_data length", () => {
  it("stays within CALLBACK_DATA_MAX_BYTES for every view", () => {
    const states: PickerState[] = [
      { date: "20271204", hour: 23, minute: 55, view: "hours" },
      { date: "20271204", hour: 23, minute: 55, view: "minutes" },
      { date: "20271204", hour: 23, minute: 55, view: "calendar", month: "202712" },
    ];

    for (const state of states) {
      const data = encodeCallbackData("p", 99999, `${encodePickerArg(state)}.c`);
      expect(Buffer.byteLength(data, "utf8")).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
    }

    const kaData = encodeCallbackData("p", 99999, "ka.20271204.2355.c");
    expect(Buffer.byteLength(kaData, "utf8")).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
  });
});

describe("dayStrip", () => {
  const nowMs = msAt("2026-12-04T12:00:00+03:00");
  const { firstDay, lastDay } = pickerBounds(nowMs, MOSCOW);

  it("shows today first and selected with right arrow on day+2 at firstDay", () => {
    const strip = dayStrip({ date: firstDay, hour: null, minute: 0, view: "hours" }, nowMs, MOSCOW);
    expect(strip).toEqual([
      { date: "20261204", selected: true, arrow: null },
      { date: "20261205", selected: false, arrow: null },
      { date: "20261206", selected: false, arrow: "right" },
    ]);
  });

  it("centers selected day with left and right arrows in mid-range", () => {
    const strip = dayStrip(
      { date: "20261210", hour: null, minute: 0, view: "hours" },
      nowMs,
      MOSCOW,
    );
    expect(strip).toEqual([
      { date: "20261209", selected: false, arrow: "left" },
      { date: "20261210", selected: true, arrow: null },
      { date: "20261211", selected: false, arrow: "right" },
    ]);
  });

  it("right-clamps at lastDay without a right arrow", () => {
    const strip = dayStrip({ date: lastDay, hour: null, minute: 0, view: "hours" }, nowMs, MOSCOW);
    expect(strip).toEqual([
      { date: "20271202", selected: false, arrow: "left" },
      { date: "20271203", selected: false, arrow: null },
      { date: "20271204", selected: true, arrow: null },
    ]);
  });
});

describe("past hours and minutes in Europe/Moscow", () => {
  it("marks past hours/minutes unselectable at 14:37 and snaps minute to 40", () => {
    const nowMs = msAt("2026-12-04T14:37:00+03:00");
    const hours = hourCells("20261204", nowMs, MOSCOW);

    for (let h = 0; h < 14; h++) {
      expect(hours[h]).toEqual({ hour: h, selectable: false });
    }
    for (let h = 14; h < 24; h++) {
      expect(hours[h]).toEqual({ hour: h, selectable: true });
    }

    const minutes = minuteCells("20261204", 14, nowMs, MOSCOW);
    expect(minutes.filter((m) => !m.selectable).map((m) => m.minute)).toEqual([
      0, 5, 10, 15, 20, 25, 30, 35,
    ]);
    expect(minutes.filter((m) => m.selectable).map((m) => m.minute)).toEqual([40, 45, 50, 55]);

    const normalized = normalizeState(
      { date: "20261204", hour: 14, minute: 0, view: "hours" },
      nowMs,
      MOSCOW,
    );
    expect(normalized).toEqual({
      date: "20261204",
      hour: 14,
      minute: 40,
      view: "hours",
    });
  });

  it("marks hour 14 unselectable at 14:56 when no 5-minute slot remains", () => {
    const nowMs = msAt("2026-12-04T14:56:00+03:00");
    const hours = hourCells("20261204", nowMs, MOSCOW);

    expect(hours[14]).toEqual({ hour: 14, selectable: false });
    expect(hours[15]).toEqual({ hour: 15, selectable: true });
  });

  it("advances firstDay to tomorrow at 23:56", () => {
    const nowMs = msAt("2026-12-04T23:56:00+03:00");
    const bounds = pickerBounds(nowMs, MOSCOW);
    expect(bounds.firstDay).toBe("20261205");

    expect(initialPickerState(null, nowMs, MOSCOW)).toEqual({
      date: "20261205",
      hour: null,
      minute: 0,
      view: "hours",
    });
  });
});

describe("upper bound on day 365", () => {
  it("marks hours and minutes past now + 365 days unselectable on lastDay", () => {
    const nowMs = msAt("2026-12-04T14:37:00+03:00");
    const { lastDay } = pickerBounds(nowMs, MOSCOW);
    expect(lastDay).toBe("20271204");

    const hours = hourCells(lastDay, nowMs, MOSCOW);
    expect(hours[13]).toEqual({ hour: 13, selectable: true });
    expect(hours[14]).toEqual({ hour: 14, selectable: true });
    expect(hours[15]).toEqual({ hour: 15, selectable: false });

    const minutes = minuteCells(lastDay, 14, nowMs, MOSCOW);
    expect(minutes.filter((m) => m.selectable).map((m) => m.minute)).toEqual([
      0, 5, 10, 15, 20, 25, 30, 35,
    ]);
    expect(minutes.filter((m) => !m.selectable).map((m) => m.minute)).toEqual([40, 45, 50, 55]);
  });
});

describe("timezones and DST", () => {
  it("returns null for non-existent spring-forward time and marks hour 2 unselectable", () => {
    expect(resolveInstant("20260308", 2, 30, NEW_YORK)).toBeNull();

    const nowMs = msAt("2026-03-08T00:10:00-05:00");
    const hours = hourCells("20260308", nowMs, NEW_YORK);
    expect(hours[1]).toEqual({ hour: 1, selectable: true });
    expect(hours[2]).toEqual({ hour: 2, selectable: false });
    expect(hours[3]).toEqual({ hour: 3, selectable: true });
  });

  it("resolves fall-back ambiguous time deterministically (EST, UTC-5)", () => {
    const resolved = resolveInstant("20261101", 1, 30, NEW_YORK);
    expect(resolved?.toISOString()).toBe("2026-11-01T06:30:00.000Z");
  });
});

describe("calendarMonth", () => {
  const nowMs = msAt("2026-12-04T12:00:00+03:00");

  it("builds 7-day Monday-start weeks with trailing next-month days and past days disabled", () => {
    const cal = calendarMonth("202612", "20261204", nowMs, MOSCOW);

    expect(cal.canPrev).toBe(false);
    expect(cal.canNext).toBe(true);
    expect(cal.weeks.length).toBeGreaterThanOrEqual(4);
    for (const week of cal.weeks) {
      expect(week).toHaveLength(7);
    }

    // 2026-12-01 is Tuesday, so Monday 2026-11-30 leads the first week
    expect(cal.weeks[0]?.[0]).toEqual({
      date: "20261130",
      day: 30,
      inMonth: false,
      selected: false,
      selectable: false,
    });
    // 2026-12-03 is before firstDay (2026-12-04)
    expect(cal.weeks[0]?.[3]).toEqual({
      date: "20261203",
      day: 3,
      inMonth: true,
      selected: false,
      selectable: false,
    });
    // 2026-12-04 is selected and selectable
    expect(cal.weeks[0]?.[4]).toEqual({
      date: "20261204",
      day: 4,
      inMonth: true,
      selected: true,
      selectable: true,
    });

    // 2026-12-31 is Thursday, so trailing days 2027-01-01..03 are inMonth: false
    const lastWeek = cal.weeks.at(-1);
    expect(lastWeek?.[6]).toEqual({
      date: "20270103",
      day: 3,
      inMonth: false,
      selected: false,
      selectable: true,
    });
  });

  it("sets canPrev=true on later months and canNext=false on lastDay's month", () => {
    const mid = calendarMonth("202706", "20270615", nowMs, MOSCOW);
    expect(mid.canPrev).toBe(true);
    expect(mid.canNext).toBe(true);

    const last = calendarMonth("202712", "20271204", nowMs, MOSCOW);
    expect(last.canPrev).toBe(true);
    expect(last.canNext).toBe(false);
  });
});

describe("normalizeState and initialPickerState", () => {
  it("drops past hour and switches minutes view back to hours when changing day to today", () => {
    const nowMs = msAt("2026-12-04T14:37:00+03:00");
    const normalized = normalizeState(
      { date: "20261204", hour: 10, minute: 30, view: "minutes" },
      nowMs,
      MOSCOW,
    );
    expect(normalized).toEqual({
      date: "20261204",
      hour: null,
      minute: 0,
      view: "hours",
    });
  });

  it("preserves a non-5-minute time when rescheduling a future post", () => {
    const nowMs = msAt("2026-12-04T12:00:00+03:00");
    const publishAt = new Date(msAt("2026-12-10T15:07:00+03:00"));

    const initial = initialPickerState(publishAt, nowMs, MOSCOW);
    expect(initial).toEqual({
      date: "20261210",
      hour: 15,
      minute: 7,
      view: "hours",
    });

    expect(normalizeState(initial, nowMs, MOSCOW)).toEqual(initial);
  });
});
