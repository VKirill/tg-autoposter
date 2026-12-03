import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";

import { HOUR_MS, MINUTE_MS } from "../../../shared/index.js";
import {
  cronWeekdays,
  nextOccurrences,
  parseRepeatLimit,
  parseStoredRepeat,
  shouldRunAt,
  toSchedulerOptions,
  untilPassed,
  validateRepeatRule,
  type RepeatRule,
} from "./repeat-rule.js";

const NOW = new Date("2026-03-10T09:00:00Z");
const ctx = { now: NOW, timeZone: "Europe/Moscow" };
const MON = 1;
const WED = 1 << 2;
const FRI = 1 << 4;
const SUN = 1 << 6;

const local = (iso: string, zone: string) => DateTime.fromISO(iso, { zone }).toJSDate();

describe("validateRepeatRule", () => {
  it.each<[RepeatRule, string[]]>([
    [{ kind: "every_hours", hours: 1 }, []],
    [{ kind: "every_hours", hours: 168 }, []],
    [{ kind: "every_hours", hours: 0 }, ["repeat_invalid_interval"]],
    [{ kind: "every_hours", hours: 169 }, ["repeat_invalid_interval"]],
    [{ kind: "every_days", days: 30, time: "23:59" }, []],
    [{ kind: "every_days", days: 31, time: "09:00" }, ["repeat_invalid_interval"]],
    [{ kind: "every_days", days: 1, time: "24:00" }, ["repeat_invalid_time"]],
    [{ kind: "weekdays", mask: 127, time: "09:00" }, []],
    [
      { kind: "weekdays", mask: 0, time: "9:00" },
      ["repeat_invalid_interval", "repeat_invalid_time"],
    ],
    [{ kind: "every_hours", hours: 2, maxCount: 365 }, []],
    [{ kind: "every_hours", hours: 2, maxCount: 0 }, ["repeat_invalid_count"]],
    [{ kind: "every_hours", hours: 2, until: "2026-03-10" }, []],
    [{ kind: "every_hours", hours: 2, until: "2026-03-09" }, ["repeat_invalid_until"]],
    [{ kind: "every_hours", hours: 2, until: "2026-02-30" }, ["repeat_invalid_until"]],
  ])("%j → %j", (rule, issues) => {
    expect(validateRepeatRule(rule, ctx)).toEqual(issues);
  });
});

describe("parseStoredRepeat", () => {
  it("keeps a valid rule and drops garbage", () => {
    expect(
      parseStoredRepeat({ kind: "every_days", days: 2, time: "10:00", until: "2026-12-31" }),
    ).toEqual({ kind: "every_days", days: 2, time: "10:00", until: "2026-12-31" });
    expect(parseStoredRepeat({ kind: "monthly" })).toBeNull();
    expect(parseStoredRepeat(null)).toBeNull();
  });
});

describe("toSchedulerOptions", () => {
  const anchor = new Date("2026-03-10T06:30:00Z");

  it("every N hours starts one interval after the anchor", () => {
    expect(toSchedulerOptions({ kind: "every_hours", hours: 6 }, anchor, "UTC")).toEqual({
      every: 6 * HOUR_MS,
      startDate: new Date(anchor.getTime() + 6 * HOUR_MS),
    });
  });

  it("weekdays Mon+Wed+Fri → '30 09 * * 1,3,5' in the channel zone", () => {
    const options = toSchedulerOptions(
      { kind: "weekdays", mask: MON | WED | FRI, time: "09:30" },
      anchor,
      "Europe/Moscow",
    );
    expect(options).toEqual({
      pattern: "30 09 * * 1,3,5",
      tz: "Europe/Moscow",
      startDate: new Date(anchor.getTime() + MINUTE_MS),
    });
  });

  it("Sunday is cron day 0", () => {
    expect(cronWeekdays(SUN)).toBe("0");
    expect(cronWeekdays(SUN | MON)).toBe("0,1");
  });

  it("every N days runs daily and ends at the end of `until`", () => {
    const options = toSchedulerOptions(
      { kind: "every_days", days: 3, time: "18:05", until: "2026-04-01" },
      anchor,
      "Europe/Berlin",
    );
    expect(options.pattern).toBe("05 18 * * *");
    expect(options.endDate).toEqual(local("2026-04-01T23:59:59.999", "Europe/Berlin"));
  });
});

describe("shouldRunAt", () => {
  const rule: RepeatRule = { kind: "every_days", days: 3, time: "10:00" };

  it("runs every third calendar day across a month end", () => {
    const anchor = local("2026-01-30T10:00", "Europe/Moscow");
    const at = (iso: string) =>
      shouldRunAt(rule, local(iso, "Europe/Moscow"), anchor, "Europe/Moscow");
    expect(at("2026-01-30T10:00")).toBe(false);
    expect(at("2026-01-31T10:00")).toBe(false);
    expect(at("2026-02-02T10:00")).toBe(true);
    expect(at("2026-02-05T10:00")).toBe(true);
    expect(at("2026-02-06T10:00")).toBe(false);
  });

  it("counts calendar days across the DST change in Berlin", () => {
    const anchor = local("2026-03-27T10:00", "Europe/Berlin");
    // 2026-03-29 has 23 hours; the third day is still 2026-03-30.
    expect(
      shouldRunAt(rule, local("2026-03-30T10:00", "Europe/Berlin"), anchor, "Europe/Berlin"),
    ).toBe(true);
    expect(
      shouldRunAt(rule, local("2026-03-29T10:00", "Europe/Berlin"), anchor, "Europe/Berlin"),
    ).toBe(false);
  });

  it("other kinds always run", () => {
    expect(shouldRunAt({ kind: "every_hours", hours: 1 }, NOW, NOW, "UTC")).toBe(true);
  });
});

describe("nextOccurrences", () => {
  it("every day keeps the wall-clock time across DST in Berlin", () => {
    const anchor = local("2026-03-28T09:00", "Europe/Berlin");
    const runs = nextOccurrences(
      { kind: "every_days", days: 1, time: "09:00" },
      anchor,
      "Europe/Berlin",
      3,
    );
    expect(
      runs.map((d) => DateTime.fromJSDate(d, { zone: "Europe/Berlin" }).toFormat("dd.LL HH:mm")),
    ).toEqual(["29.03 09:00", "30.03 09:00", "31.03 09:00"]);
    expect(runs[1]!.getTime() - runs[0]!.getTime()).toBe(24 * HOUR_MS);
    expect(runs[0]!.getTime() - anchor.getTime()).toBe(23 * HOUR_MS);
  });

  it("weekdays in Moscow include the same day when the time is later", () => {
    const anchor = local("2026-03-09T08:00", "Europe/Moscow"); // Monday
    const runs = nextOccurrences(
      { kind: "weekdays", mask: MON | FRI, time: "09:30" },
      anchor,
      "Europe/Moscow",
      3,
    );
    expect(
      runs.map((d) =>
        DateTime.fromJSDate(d, { zone: "Europe/Moscow" }).toFormat("ccc dd.LL HH:mm"),
      ),
    ).toEqual(["Mon 09.03 09:30", "Fri 13.03 09:30", "Mon 16.03 09:30"]);
  });

  it("stops at `until` and `maxCount`", () => {
    const anchor = new Date("2026-03-10T00:00:00Z");
    expect(
      nextOccurrences({ kind: "every_hours", hours: 12, maxCount: 2 }, anchor, "UTC", 5),
    ).toHaveLength(2);
    expect(
      nextOccurrences({ kind: "every_hours", hours: 12, until: "2026-03-10" }, anchor, "UTC", 5),
    ).toEqual([new Date("2026-03-10T12:00:00Z")]);
  });

  it("starts after `now` for a long-running series", () => {
    const anchor = new Date("2026-03-01T00:00:00Z");
    const runs = nextOccurrences({ kind: "every_hours", hours: 6 }, anchor, "UTC", 2, NOW);
    expect(runs).toEqual([new Date("2026-03-10T12:00:00Z"), new Date("2026-03-10T18:00:00Z")]);
  });
});

describe("untilPassed", () => {
  it("is inclusive of the until day in the zone", () => {
    const rule: RepeatRule = { kind: "every_hours", hours: 1, until: "2026-03-10" };
    expect(untilPassed(rule, local("2026-03-10T23:30", "Europe/Moscow"), "Europe/Moscow")).toBe(
      false,
    );
    expect(untilPassed(rule, local("2026-03-11T00:10", "Europe/Moscow"), "Europe/Moscow")).toBe(
      true,
    );
  });
});

describe("parseRepeatLimit", () => {
  it.each([
    ["10 раз", { maxCount: 10 }],
    ["10 times", { maxCount: 10 }],
    ["1 time", { maxCount: 1 }],
    ["7", { maxCount: 7 }],
    ["до 31.12", { until: "2026-12-31" }],
    ["until 31.12.2027", { until: "2027-12-31" }],
    ["01.03", { until: "2027-03-01" }],
    ["10.03", { until: "2026-03-10" }],
  ])("%j → %j", (input, expected) => {
    expect(parseRepeatLimit(input, "Europe/Moscow", NOW)).toEqual(expected);
  });

  it.each(["", "завтра", "31.02", "ten times"])("rejects %j", (input) => {
    expect(parseRepeatLimit(input, "Europe/Moscow", NOW)).toBeNull();
  });
});
