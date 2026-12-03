// i18n-exempt: recurring date parser keywords for Russian and English user input
import { DateTime } from "luxon";
import { z } from "zod";

import { HOUR_MS, MINUTE_MS } from "../../../shared/index.js";

type RepeatLimit = { readonly until?: string; readonly maxCount?: number };

/** How a published post repeats; `time` is wall-clock `HH:MM` in the channel time zone. */
export type RepeatRule =
  | ({ readonly kind: "every_hours"; readonly hours: number } & RepeatLimit)
  | ({ readonly kind: "every_days"; readonly days: number; readonly time: string } & RepeatLimit)
  | ({ readonly kind: "weekdays"; readonly mask: number; readonly time: string } & RepeatLimit);

export type RepeatIssueCode =
  | "repeat_invalid_interval"
  | "repeat_invalid_time"
  | "repeat_invalid_until"
  | "repeat_invalid_count";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const limit = {
  until: z.string().regex(ISO_DATE).optional(),
  maxCount: z.number().int().optional(),
};

/** Shape check for stored options; ranges are checked by `validateRepeatRule`. */
export const repeatRuleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("every_hours"), hours: z.number().int(), ...limit }),
  z.object({ kind: z.literal("every_days"), days: z.number().int(), time: z.string(), ...limit }),
  z.object({ kind: z.literal("weekdays"), mask: z.number().int(), time: z.string(), ...limit }),
]);

/** Stored value → rule, or null when missing or malformed. */
export function parseStoredRepeat(raw: unknown): RepeatRule | null {
  const parsed = repeatRuleSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { until, maxCount, ...rest } = parsed.data;
  return {
    ...rest,
    ...(until !== undefined ? { until } : {}),
    ...(maxCount !== undefined ? { maxCount } : {}),
  } as RepeatRule;
}

const today = (now: Date, timeZone: string) =>
  DateTime.fromJSDate(now, { zone: timeZone }).toISODate() ?? "";

export function validateRepeatRule(
  rule: RepeatRule,
  context: { readonly now: Date; readonly timeZone: string },
): RepeatIssueCode[] {
  const issues: RepeatIssueCode[] = [];
  const inRange = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;
  switch (rule.kind) {
    case "every_hours":
      if (!inRange(rule.hours, 1, 168)) issues.push("repeat_invalid_interval");
      break;
    case "every_days":
      if (!inRange(rule.days, 1, 30)) issues.push("repeat_invalid_interval");
      if (!TIME.test(rule.time)) issues.push("repeat_invalid_time");
      break;
    case "weekdays":
      if (!inRange(rule.mask, 1, 127)) issues.push("repeat_invalid_interval");
      if (!TIME.test(rule.time)) issues.push("repeat_invalid_time");
      break;
  }
  if (rule.until !== undefined) {
    const valid = ISO_DATE.test(rule.until) && DateTime.fromISO(rule.until).isValid;
    if (!valid || rule.until < today(context.now, context.timeZone)) {
      issues.push("repeat_invalid_until");
    }
  }
  if (rule.maxCount !== undefined && !inRange(rule.maxCount, 1, 365)) {
    issues.push("repeat_invalid_count");
  }
  return issues;
}

export interface RepeatSchedulerOptions {
  readonly every?: number;
  readonly pattern?: string;
  readonly tz?: string;
  readonly startDate: Date;
  readonly endDate?: Date;
}

/** Bit 0 = Monday … bit 6 = Sunday → cron day-of-week numbers (Sunday = 0), ascending. */
export function cronWeekdays(mask: number): string {
  const days: number[] = [];
  for (let bit = 0; bit < 7; bit += 1) {
    if (mask & (1 << bit)) days.push((bit + 1) % 7);
  }
  return days.sort((a, b) => a - b).join(",");
}

function cronTime(time: string): string {
  const [hh, mm] = time.split(":");
  return `${mm ?? "00"} ${hh ?? "00"}`;
}

function endOfDay(date: string, timeZone: string): Date {
  return DateTime.fromISO(date, { zone: timeZone }).endOf("day").toJSDate();
}

/** BullMQ scheduler options. N-day spacing runs daily and is filtered by `shouldRunAt`. */
export function toSchedulerOptions(
  rule: RepeatRule,
  anchor: Date,
  timeZone: string,
): RepeatSchedulerOptions {
  const endDate = rule.until ? { endDate: endOfDay(rule.until, timeZone) } : {};
  const afterAnchor = new Date(anchor.getTime() + MINUTE_MS);
  switch (rule.kind) {
    case "every_hours": {
      const every = rule.hours * HOUR_MS;
      return { every, startDate: new Date(anchor.getTime() + every), ...endDate };
    }
    case "every_days":
      return {
        pattern: `${cronTime(rule.time)} * * *`,
        tz: timeZone,
        startDate: afterAnchor,
        ...endDate,
      };
    case "weekdays":
      return {
        pattern: `${cronTime(rule.time)} * * ${cronWeekdays(rule.mask)}`,
        tz: timeZone,
        startDate: afterAnchor,
        ...endDate,
      };
  }
}

function calendarDaysBetween(from: Date, to: Date, timeZone: string): number {
  const a = DateTime.fromJSDate(from, { zone: timeZone }).startOf("day");
  const b = DateTime.fromJSDate(to, { zone: timeZone }).startOf("day");
  return Math.round(b.diff(a, "days").days);
}

/** Whether a scheduler run at `slot` should create a child (N-day spacing). */
export function shouldRunAt(rule: RepeatRule, slot: Date, anchor: Date, timeZone: string): boolean {
  if (rule.kind !== "every_days") return true;
  const days = calendarDaysBetween(anchor, slot, timeZone);
  return days > 0 && days % rule.days === 0;
}

/** Whether `until` (inclusive, in the channel zone) has passed at `now`. */
export function untilPassed(rule: RepeatRule, now: Date, timeZone: string): boolean {
  return rule.until !== undefined && today(now, timeZone) > rule.until;
}

function atTime(day: DateTime, time: string): DateTime {
  const [hh, mm] = time.split(":").map(Number);
  return day.set({ hour: hh ?? 0, minute: mm ?? 0, second: 0, millisecond: 0 });
}

/** The next `count` runs after `max(anchor, now)`, for the menu preview. */
export function nextOccurrences(
  rule: RepeatRule,
  anchor: Date,
  timeZone: string,
  count: number,
  now: Date = anchor,
): Date[] {
  const after = Math.max(anchor.getTime(), now.getTime());
  const end = rule.until ? endOfDay(rule.until, timeZone).getTime() : Number.POSITIVE_INFINITY;
  const limit = Math.min(count, rule.maxCount ?? count);
  const result: Date[] = [];
  const push = (at: DateTime) => {
    const ms = at.toMillis();
    if (ms > after && ms <= end && result.length < limit) result.push(at.toJSDate());
  };

  if (rule.kind === "every_hours") {
    const every = rule.hours * HOUR_MS;
    const skipped = Math.max(0, Math.floor((after - anchor.getTime()) / every));
    for (let k = skipped + 1; result.length < limit && k < skipped + 1000; k += 1) {
      const ms = anchor.getTime() + k * every;
      if (ms > end) break;
      push(DateTime.fromMillis(ms, { zone: timeZone }));
    }
    return result;
  }

  const start = DateTime.fromJSDate(anchor, { zone: timeZone }).startOf("day");
  for (let day = 0; result.length < limit && day < 800; day += 1) {
    const date = start.plus({ days: day });
    if (date.toMillis() > end) break;
    if (rule.kind === "every_days") {
      if (day === 0 || day % rule.days !== 0) continue;
    } else if (!(rule.mask & (1 << (date.weekday - 1)))) {
      continue;
    }
    push(atTime(date, rule.time));
  }
  return result;
}

const LIMIT_COUNT = /^(\d+)\s*(раз|раза|times?)?$/u;
const LIMIT_DATE = /^(?:до|until)?\s*(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/u;

/**
 * `10 раз`, `10 times`, `до 31.12`, `until 31.12.2026`. A date without a year
 * is this year, or next year when it has already passed.
 */
export function parseRepeatLimit(
  input: string,
  timeZone: string,
  now: Date,
): { until: string } | { maxCount: number } | null {
  const value = input.trim().toLowerCase();
  const count = LIMIT_COUNT.exec(value);
  if (count) return { maxCount: Number(count[1]) };
  const date = LIMIT_DATE.exec(value);
  if (!date) return null;
  const local = DateTime.fromJSDate(now, { zone: timeZone });
  const day = Number(date[1]);
  const month = Number(date[2]);
  let candidate = DateTime.fromObject(
    { year: date[3] ? Number(date[3]) : local.year, month, day },
    { zone: timeZone },
  );
  if (!candidate.isValid) return null;
  if (!date[3] && candidate.startOf("day") < local.startOf("day")) {
    candidate = candidate.plus({ years: 1 });
  }
  return { until: candidate.toISODate() ?? "" };
}

/** `HH:MM` of `at` in the zone, for "every day at the publish time". */
export function wallClockTime(at: Date, timeZone: string): string {
  return DateTime.fromJSDate(at, { zone: timeZone }).toFormat("HH:mm");
}
