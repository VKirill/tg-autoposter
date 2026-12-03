import { DateTime } from "luxon";

export interface SlotTime {
  /** 0 = Monday … 6 = Sunday. */
  readonly weekday: number;
  /** 0-1439 in the channel time zone. */
  readonly minuteOfDay: number;
}

/** Two posts closer than this are considered to share a slot. */
const TAKEN_WINDOW_MS = 60_000;

/**
 * The first slot at or after `from` that no taken publish time occupies,
 * looking `horizonDays` local days ahead. Local times in a DST gap shift forward.
 */
export function findNextFreeSlot(
  slots: readonly SlotTime[],
  taken: readonly Date[],
  from: Date,
  timezone: string,
  horizonDays = 28,
): Date | null {
  if (slots.length === 0) return null;
  const takenMs = taken.map((date) => date.getTime());
  const start = DateTime.fromJSDate(from, { zone: timezone }).startOf("day");
  const fromMs = from.getTime();
  const sorted = [...slots].sort((a, b) => a.minuteOfDay - b.minuteOfDay);

  for (let offset = 0; offset <= horizonDays; offset += 1) {
    const day = start.plus({ days: offset });
    const weekday = day.weekday - 1;
    for (const slot of sorted) {
      if (slot.weekday !== weekday) continue;
      const candidate = day
        .set({ hour: Math.floor(slot.minuteOfDay / 60), minute: slot.minuteOfDay % 60 })
        .toMillis();
      if (candidate < fromMs) continue;
      if (takenMs.some((time) => Math.abs(candidate - time) < TAKEN_WINDOW_MS)) continue;
      return new Date(candidate);
    }
  }
  return null;
}
