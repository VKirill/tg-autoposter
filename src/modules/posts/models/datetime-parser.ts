// i18n-exempt: date parser keywords for Russian and English user input
import { DateTime, type DurationLikeObject } from "luxon";

import { err, ok, type Result } from "../../../shared/index.js";

export type DateTimeParseErrorCode =
  "datetime_unrecognized" | "datetime_invalid" | "datetime_in_past";

export interface DateTimeParseError {
  readonly code: DateTimeParseErrorCode;
}

export interface DateTimeParseContext {
  readonly now: Date;
  /** IANA zone the user means (the channel time zone). */
  readonly timezone: string;
}

const SHORT_OFFSET = /^\+(\d{1,3})\s*(m|min|м|мин|h|ч|d|д)$/;
const IN_OFFSET =
  /^(?:через|in)\s+(?:(\d{1,3})\s*)?(минуту|минуты|минут|мин|час|часа|часов|ч|день|дня|дней|minute|minutes|mins|min|hour|hours|h|day|days)$/;
const DAY_AND_TIME = /^(сегодня|today|завтра|tomorrow|послезавтра)\s+(\d{1,2}):(\d{2})$/;
const TIME_ONLY = /^(\d{1,2}):(\d{2})$/;
const DATE_AND_TIME = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{2}|\d{4}))?\s+(\d{1,2}):(\d{2})$/;

const DAY_OFFSET: Readonly<Record<string, number>> = {
  сегодня: 0,
  today: 0,
  завтра: 1,
  tomorrow: 1,
  послезавтра: 2,
};

/** A year without an explicit value means "next year" once it is this far in the past. */
const PAST_YEAR_WINDOW_DAYS = 30;

function unitOf(token: string): keyof DurationLikeObject {
  if (/^(m|min|mins|minute|minutes|м|мин|минуту|минуты|минут)$/.test(token)) return "minutes";
  if (/^(h|hour|hours|ч|час|часа|часов)$/.test(token)) return "hours";
  return "days";
}

function normalize(input: string): string {
  return input.trim().toLowerCase().replace(/ё/g, "е").replace(/,/g, " ").replace(/\s+/g, " ");
}

function validClock(hour: number, minute: number): boolean {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

type Parsed = Result<DateTime, DateTimeParseError>;

function atClock(day: DateTime, hour: number, minute: number): Parsed {
  if (!validClock(hour, minute)) return err({ code: "datetime_invalid" });
  return ok(day.set({ hour, minute, second: 0, millisecond: 0 }));
}

function parseInZone(text: string, now: DateTime): Parsed {
  const short = SHORT_OFFSET.exec(text);
  if (short) {
    return ok(
      now.plus({ [unitOf(short[2] ?? "")]: Number(short[1]) }).set({ second: 0, millisecond: 0 }),
    );
  }
  const relative = IN_OFFSET.exec(text);
  if (relative) {
    const amount = relative[1] === undefined ? 1 : Number(relative[1]);
    return ok(now.plus({ [unitOf(relative[2] ?? "")]: amount }).set({ second: 0, millisecond: 0 }));
  }
  const dayAndTime = DAY_AND_TIME.exec(text);
  if (dayAndTime) {
    const day = now.startOf("day").plus({ days: DAY_OFFSET[dayAndTime[1] ?? ""] ?? 0 });
    return atClock(day, Number(dayAndTime[2]), Number(dayAndTime[3]));
  }
  const timeOnly = TIME_ONLY.exec(text);
  if (timeOnly) {
    const today = atClock(now.startOf("day"), Number(timeOnly[1]), Number(timeOnly[2]));
    if (!today.ok || today.value > now) return today;
    return atClock(now.startOf("day").plus({ days: 1 }), Number(timeOnly[1]), Number(timeOnly[2]));
  }
  const dated = DATE_AND_TIME.exec(text);
  if (dated) {
    const [, day, month, year, hour, minute] = dated;
    if (!validClock(Number(hour), Number(minute))) return err({ code: "datetime_invalid" });
    const build = (y: number) =>
      DateTime.fromObject(
        {
          year: y,
          month: Number(month),
          day: Number(day),
          hour: Number(hour),
          minute: Number(minute),
        },
        { zone: now.zone },
      );
    if (year !== undefined) {
      const explicit = build(year.length === 2 ? 2000 + Number(year) : Number(year));
      return explicit.isValid ? ok(explicit) : err({ code: "datetime_invalid" });
    }
    const thisYear = build(now.year);
    if (!thisYear.isValid) return err({ code: "datetime_invalid" });
    if (thisYear < now.minus({ days: PAST_YEAR_WINDOW_DAYS })) {
      const nextYear = build(now.year + 1);
      return nextYear.isValid ? ok(nextYear) : err({ code: "datetime_invalid" });
    }
    return ok(thisYear);
  }
  return err({ code: "datetime_unrecognized" });
}

/**
 * Free-text date and time in RU or EN, read in the channel's time zone:
 * `+30m`, `через 2 часа`, `завтра 9:00`, `18:30`, `26.11 11:00`, `26.11.2026 11:00`.
 */
export function parseDateTime(
  input: string,
  context: DateTimeParseContext,
): Result<Date, DateTimeParseError> {
  const now = DateTime.fromJSDate(context.now, { zone: context.timezone });
  const parsed = parseInZone(normalize(input), now);
  if (!parsed.ok) return parsed;
  if (parsed.value.toMillis() <= context.now.getTime()) return err({ code: "datetime_in_past" });
  return ok(parsed.value.toJSDate());
}
