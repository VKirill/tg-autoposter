// i18n-exempt: schedule parser keywords for Russian and English user input
import { err, ok, type Result } from "../../../shared/index.js";
import type { SlotProfile } from "./post-status.js";

export interface SlotSpec {
  /** 0 = Monday … 6 = Sunday, sorted, unique. */
  readonly weekdays: number[];
  /** Minutes of the local day, sorted, unique. */
  readonly minutes: number[];
  readonly profile: SlotProfile;
}

export interface SlotSpecError {
  readonly code: "slot_spec_invalid";
}

const DAY_NAMES: readonly (readonly string[])[] = [
  ["пн", "mon"],
  ["вт", "tue"],
  ["ср", "wed"],
  ["чт", "thu"],
  ["пт", "fri"],
  ["сб", "sat"],
  ["вс", "sun"],
];

const DAY_GROUPS: Readonly<Record<string, readonly number[]>> = {
  ежедневно: [0, 1, 2, 3, 4, 5, 6],
  "каждый день": [0, 1, 2, 3, 4, 5, 6],
  daily: [0, 1, 2, 3, 4, 5, 6],
  будни: [0, 1, 2, 3, 4],
  weekdays: [0, 1, 2, 3, 4],
  выходные: [5, 6],
  weekends: [5, 6],
};

const TIME = /^(\d{1,2}):(\d{2})$/;
const PROFILE_AD = new Set(["реклама", "ad"]);

function dayIndex(name: string): number | null {
  const index = DAY_NAMES.findIndex((names) => names.includes(name));
  return index === -1 ? null : index;
}

/** `пн`, `mon` or a range `пн-пт` (wraps past Sunday: `пт-пн`). */
function parseDayItem(item: string): number[] | null {
  const range = /^([a-zа-я]+)-([a-zа-я]+)$/.exec(item);
  if (range) {
    const from = dayIndex(range[1] ?? "");
    const to = dayIndex(range[2] ?? "");
    if (from === null || to === null) return null;
    const days: number[] = [];
    for (let day = from; ; day = (day + 1) % 7) {
      days.push(day);
      if (day === to) break;
    }
    return days;
  }
  const single = dayIndex(item);
  return single === null ? null : [single];
}

function parseDays(tokens: readonly string[]): number[] | null {
  const group = DAY_GROUPS[tokens.join(" ")];
  if (group) return [...group];
  const days: number[] = [];
  for (const token of tokens) {
    const parsed = parseDayItem(token);
    if (!parsed) return null;
    days.push(...parsed);
  }
  return days.length > 0 ? days : null;
}

const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);

/** `<days> <times> [реклама|ad]`, e.g. `пн-пт 09:00 18:00`, `weekends 9:00, 21:00`, `сб 11:00 ad`. */
export function parseSlotSpec(input: string): Result<SlotSpec, SlotSpecError> {
  const invalid = err({ code: "slot_spec_invalid" as const });
  const tokens = input
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[\s,]+/)
    .filter((token) => token !== "");

  let profile: SlotProfile = "regular";
  if (tokens.length > 0 && PROFILE_AD.has(tokens[tokens.length - 1] ?? "")) {
    profile = "ad";
    tokens.pop();
  }
  const minutes: number[] = [];
  while (tokens.length > 0) {
    const match = TIME.exec(tokens[tokens.length - 1] ?? "");
    if (!match) break;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) return invalid;
    minutes.push(hour * 60 + minute);
    tokens.pop();
  }
  if (minutes.length === 0 || tokens.length === 0) return invalid;
  const weekdays = parseDays(tokens);
  if (!weekdays) return invalid;
  return ok({ weekdays: unique(weekdays), minutes: unique(minutes), profile });
}
