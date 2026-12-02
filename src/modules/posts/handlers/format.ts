import { DateTime } from "luxon";

/** `чт 26 нояб. 11:00` / `Thu 26 Nov 11:00` in the channel time zone. */
export function formatWhen(date: Date, locale: string, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: timezone })
    .setLocale(locale)
    .toFormat("ccc d LLL HH:mm");
}

/** Short weekday name; `weekday` is 0 = Monday … 6 = Sunday. */
export function weekdayName(weekday: number, locale: string): string {
  // 2024-01-01 was a Monday.
  return DateTime.fromObject({ year: 2024, month: 1, day: 1 + weekday })
    .setLocale(locale)
    .toFormat("ccc");
}

export function formatMinute(minuteOfDay: number): string {
  const hours = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const minutes = String(minuteOfDay % 60).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Slot ids travel in callback data as 32 hex digits (no dashes). */
export function uuidToHex(id: string): string {
  return id.replace(/-/g, "");
}

export function hexToUuid(hex: string): string | null {
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
