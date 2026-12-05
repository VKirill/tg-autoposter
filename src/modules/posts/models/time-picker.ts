import { DateTime } from "luxon";
import { DAY_MS } from "../../../shared/index.js";

export const PICKER_MIN_LEAD_MS = 30_000;
export const PICKER_MAX_AHEAD_MS = 365 * DAY_MS;
export const PICKER_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55] as const;

export type PickerView = "hours" | "minutes" | "calendar";

export interface PickerState {
  readonly date: string;
  readonly hour: number | null;
  readonly minute: number;
  readonly view: PickerView;
  readonly month?: string;
}

export interface PickerBounds {
  readonly minInstantMs: number;
  readonly maxInstantMs: number;
  readonly firstDay: string;
  readonly lastDay: string;
}

export interface HourCell {
  readonly hour: number;
  readonly selectable: boolean;
}

export interface MinuteCell {
  readonly minute: number;
  readonly selectable: boolean;
}

export interface DayStripItem {
  readonly date: string;
  readonly selected: boolean;
  readonly arrow: "left" | "right" | null;
}

export interface CalendarCell {
  readonly date: string;
  readonly day: number;
  readonly inMonth: boolean;
  readonly selected: boolean;
  readonly selectable: boolean;
}

export interface CalendarMonth {
  readonly month: string;
  readonly weeks: readonly (readonly CalendarCell[])[];
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly prevMonth: string;
  readonly nextMonth: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseYyyyLlDd(date: string): { year: number; month: number; day: number } | null {
  if (!/^\d{8}$/.test(date)) return null;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6));
  const day = Number(date.slice(6, 8));
  const dt = DateTime.utc(year, month, day);
  if (!dt.isValid || dt.year !== year || dt.month !== month || dt.day !== day) {
    return null;
  }
  return { year, month, day };
}

function parseYyyyLl(monthStr: string): { year: number; month: number } | null {
  if (!/^\d{6}$/.test(monthStr)) return null;
  const year = Number(monthStr.slice(0, 4));
  const month = Number(monthStr.slice(4, 6));
  if (month < 1 || month > 12) return null;
  return { year, month };
}

function addDays(date: string, deltaDays: number): string {
  const parsed = parseYyyyLlDd(date);
  if (!parsed) return date;
  return DateTime.utc(parsed.year, parsed.month, parsed.day)
    .plus({ days: deltaDays })
    .toFormat("yyyyLLdd");
}

export function encodePickerArg(state: PickerState): string {
  const hh = state.hour === null ? "xx" : pad2(state.hour);
  const mm = pad2(state.minute);
  if (state.view === "calendar") {
    const month = state.month ?? state.date.slice(0, 6);
    return `kc.${month}.${state.date}.${hh}.${mm}`;
  }
  const viewChar = state.view === "hours" ? "h" : "m";
  return `k.${state.date}.${hh}.${mm}.${viewChar}`;
}

function parseHourToken(token: string): number | null | undefined {
  if (token === "xx") return null;
  if (!/^\d{2}$/.test(token)) return undefined;
  const hour = Number(token);
  if (hour < 0 || hour > 23) return undefined;
  return hour;
}

function parseMinuteToken(token: string): number | undefined {
  if (!/^\d{2}$/.test(token)) return undefined;
  const minute = Number(token);
  if (minute < 0 || minute > 59) return undefined;
  return minute;
}

export function parsePickerArg(arg: string): PickerState | null {
  const parts = arg.split(".");
  if (parts[0] === "k" && parts.length === 5) {
    const [, date, hhToken, mmToken, viewToken] = parts;
    if (!date || !hhToken || !mmToken || !viewToken) return null;
    if (!parseYyyyLlDd(date)) return null;
    const hour = parseHourToken(hhToken);
    if (hour === undefined) return null;
    const minute = parseMinuteToken(mmToken);
    if (minute === undefined) return null;
    if (viewToken !== "h" && viewToken !== "m") return null;
    return {
      date,
      hour,
      minute,
      view: viewToken === "h" ? "hours" : "minutes",
    };
  }

  if (parts[0] === "kc" && parts.length === 5) {
    const [, month, date, hhToken, mmToken] = parts;
    if (!month || !date || !hhToken || !mmToken) return null;
    if (!parseYyyyLl(month)) return null;
    if (!parseYyyyLlDd(date)) return null;
    const hour = parseHourToken(hhToken);
    if (hour === undefined) return null;
    const minute = parseMinuteToken(mmToken);
    if (minute === undefined) return null;
    return {
      date,
      hour,
      minute,
      view: "calendar",
      month,
    };
  }

  return null;
}

export function resolveInstant(
  date: string,
  hour: number,
  minute: number,
  zone: string,
): Date | null {
  const parsed = parseYyyyLlDd(date);
  if (!parsed) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;

  const dt = DateTime.fromObject(
    {
      year: parsed.year,
      month: parsed.month,
      day: parsed.day,
      hour,
      minute,
      second: 0,
      millisecond: 0,
    },
    { zone },
  );

  if (!dt.isValid) return null;
  if (
    dt.year !== parsed.year ||
    dt.month !== parsed.month ||
    dt.day !== parsed.day ||
    dt.hour !== hour ||
    dt.minute !== minute
  ) {
    return null;
  }

  return dt.toJSDate();
}

function hasAnySelectableSlot(
  date: string,
  minInstantMs: number,
  maxInstantMs: number,
  zone: string,
): boolean {
  for (let hour = 0; hour < 24; hour++) {
    for (const minute of PICKER_MINUTES) {
      const inst = resolveInstant(date, hour, minute, zone);
      if (inst !== null) {
        const ms = inst.getTime();
        if (ms > minInstantMs && ms <= maxInstantMs) {
          return true;
        }
      }
    }
  }
  return false;
}

export function pickerBounds(nowMs: number, zone: string): PickerBounds {
  const minInstantMs = nowMs + PICKER_MIN_LEAD_MS;
  const maxInstantMs = nowMs + PICKER_MAX_AHEAD_MS;
  const today = DateTime.fromMillis(nowMs, { zone }).toFormat("yyyyLLdd");
  const firstDay = hasAnySelectableSlot(today, minInstantMs, maxInstantMs, zone)
    ? today
    : addDays(today, 1);
  const lastDay = DateTime.fromMillis(maxInstantMs, { zone }).toFormat("yyyyLLdd");
  return { minInstantMs, maxInstantMs, firstDay, lastDay };
}

export function minuteCells(date: string, hour: number, nowMs: number, zone: string): MinuteCell[] {
  const minInstantMs = nowMs + PICKER_MIN_LEAD_MS;
  const maxInstantMs = nowMs + PICKER_MAX_AHEAD_MS;
  return PICKER_MINUTES.map((minute) => {
    const inst = resolveInstant(date, hour, minute, zone);
    const selectable =
      inst !== null && inst.getTime() > minInstantMs && inst.getTime() <= maxInstantMs;
    return { minute, selectable };
  });
}

export function hourCells(date: string, nowMs: number, zone: string): HourCell[] {
  const cells: HourCell[] = [];
  for (let hour = 0; hour < 24; hour++) {
    const selectable = minuteCells(date, hour, nowMs, zone).some((c) => c.selectable);
    cells.push({ hour, selectable });
  }
  return cells;
}

export function dayStrip(state: PickerState, nowMs: number, zone: string): DayStripItem[] {
  const { firstDay, lastDay } = pickerBounds(nowMs, zone);
  const selectedDate = state.date;

  if (selectedDate <= firstDay) {
    const d0 = firstDay;
    const d1 = addDays(firstDay, 1);
    const d2 = addDays(firstDay, 2);
    return [
      { date: d0, selected: true, arrow: null },
      { date: d1, selected: false, arrow: null },
      { date: d2, selected: false, arrow: d2 < lastDay ? "right" : null },
    ];
  }

  if (selectedDate >= lastDay) {
    const d0 = addDays(lastDay, -2);
    const d1 = addDays(lastDay, -1);
    const d2 = lastDay;
    return [
      { date: d0, selected: false, arrow: d0 > firstDay ? "left" : null },
      { date: d1, selected: false, arrow: null },
      { date: d2, selected: true, arrow: null },
    ];
  }

  return [
    { date: addDays(selectedDate, -1), selected: false, arrow: "left" },
    { date: selectedDate, selected: true, arrow: null },
    { date: addDays(selectedDate, 1), selected: false, arrow: "right" },
  ];
}

export function calendarMonth(
  month: string,
  selectedDate: string,
  nowMs: number,
  zone: string,
): CalendarMonth {
  const parsed = parseYyyyLl(month);
  if (!parsed) {
    throw new Error(`Invalid month format: ${month}`);
  }

  const { firstDay, lastDay } = pickerBounds(nowMs, zone);
  const monthStart = DateTime.utc(parsed.year, parsed.month, 1);
  const monthEnd = monthStart.endOf("month");

  const gridStart = monthStart.minus({ days: monthStart.weekday - 1 });
  const gridEnd = monthEnd.plus({ days: 7 - monthEnd.weekday });

  const weeks: CalendarCell[][] = [];
  let currentWeek: CalendarCell[] = [];
  let cursor = gridStart;

  while (cursor <= gridEnd) {
    const date = cursor.toFormat("yyyyLLdd");
    currentWeek.push({
      date,
      day: cursor.day,
      inMonth: cursor.month === parsed.month && cursor.year === parsed.year,
      selected: date === selectedDate,
      selectable: date >= firstDay && date <= lastDay,
    });
    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
    cursor = cursor.plus({ days: 1 });
  }

  const prevMonth = monthStart.minus({ months: 1 }).toFormat("yyyyLL");
  const nextMonth = monthStart.plus({ months: 1 }).toFormat("yyyyLL");

  return {
    month,
    weeks,
    canPrev: prevMonth >= firstDay.slice(0, 6),
    canNext: nextMonth <= lastDay.slice(0, 6),
    prevMonth,
    nextMonth,
  };
}

export function normalizeState(state: PickerState, nowMs: number, zone: string): PickerState {
  const { minInstantMs, maxInstantMs, firstDay, lastDay } = pickerBounds(nowMs, zone);

  let date = state.date;
  if (date < firstDay) date = firstDay;
  if (date > lastDay) date = lastDay;

  let hour = state.hour;
  let minute = state.minute;
  let view = state.view;

  if (hour !== null) {
    const inst = resolveInstant(date, hour, minute, zone);
    if (inst !== null && inst.getTime() > minInstantMs && inst.getTime() <= maxInstantMs) {
      // keep valid (date, hour, minute)
    } else {
      const cells = minuteCells(date, hour, nowMs, zone);
      const firstSelectable = cells.find((c) => c.selectable);
      if (firstSelectable) {
        minute = firstSelectable.minute;
      } else {
        hour = null;
        minute = 0;
        if (view === "minutes") {
          view = "hours";
        }
      }
    }
  }

  if (hour === null && view === "minutes") {
    view = "hours";
  }

  if (view === "calendar") {
    const minMonth = firstDay.slice(0, 6);
    const maxMonth = lastDay.slice(0, 6);
    let month = state.month ?? date.slice(0, 6);
    if (month < minMonth) month = minMonth;
    if (month > maxMonth) month = maxMonth;
    return { date, hour, minute, view, month };
  }

  return { date, hour, minute, view };
}

export function initialPickerState(
  publishAt: Date | null,
  nowMs: number,
  zone: string,
): PickerState {
  if (
    publishAt !== null &&
    publishAt.getTime() > nowMs + PICKER_MIN_LEAD_MS &&
    publishAt.getTime() <= nowMs + PICKER_MAX_AHEAD_MS
  ) {
    const dt = DateTime.fromJSDate(publishAt, { zone });
    return normalizeState(
      {
        date: dt.toFormat("yyyyLLdd"),
        hour: dt.hour,
        minute: dt.minute,
        view: "hours",
      },
      nowMs,
      zone,
    );
  }

  const { firstDay } = pickerBounds(nowMs, zone);
  return {
    date: firstDay,
    hour: null,
    minute: 0,
    view: "hours",
  };
}
