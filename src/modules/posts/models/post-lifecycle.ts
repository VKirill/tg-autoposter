// i18n-exempt: duration parser keywords for Russian and English user input
import { err, MINUTE_MS, ok, type Result } from "../../../shared/index.js";

/** Last minute after publishing at which a bot may still delete the message (47 h 50 min). */
export const DELETE_WINDOW_MINUTES = 47 * 60 + 50;
export const MIN_LIFECYCLE_MINUTES = 5;
export const MAX_LIFECYCLE_MINUTES = 30 * 24 * 60;

/** 1, 2, 3, 4, 5, 6, 7, 8, 12, 24, 36, 48, 72 h, 4, 5, 10 d. */
export const PIN_PRESETS_MINUTES = [
  60, 120, 180, 240, 300, 360, 420, 480, 720, 1440, 2160, 2880, 4320, 5760, 7200, 14400,
] as const;
/** Same 16 presets as pin, with 48 h stored as `DELETE_WINDOW_MINUTES` (47 h 50 min). */
export const DELETE_PRESETS_MINUTES = [
  60,
  120,
  180,
  240,
  300,
  360,
  420,
  480,
  720,
  1440,
  2160,
  DELETE_WINDOW_MINUTES,
  4320,
  5760,
  7200,
  14400,
] as const;

/** Structural subset of `PostOptions`, so post options pass without mapping. */
export interface LifecycleOptions {
  readonly pin?: boolean;
  readonly unpinAfterMinutes?: number | null;
  readonly deleteAfterMinutes?: number | null;
}

export type LifecycleWarning = "delete_after_48h_reminder" | "unpin_after_delete_skipped";

export type LifecycleIssue =
  | {
      readonly code: "lifecycle_minutes_out_of_range";
      readonly field: "unpinAfterMinutes" | "deleteAfterMinutes";
      readonly min: number;
      readonly max: number;
    }
  | { readonly code: "unpin_requires_pin" };

export interface LifecyclePlan {
  readonly pinAt?: Date;
  readonly unpinAt?: Date;
  readonly deleteAt?: Date;
  readonly deleteReminderAt?: Date;
  readonly warnings: readonly LifecycleWarning[];
}

function minutesInRange(value: number): boolean {
  return (
    Number.isInteger(value) && value >= MIN_LIFECYCLE_MINUTES && value <= MAX_LIFECYCLE_MINUTES
  );
}

export function validateLifecycleOptions(options: LifecycleOptions): LifecycleIssue[] {
  const issues: LifecycleIssue[] = [];
  for (const field of ["unpinAfterMinutes", "deleteAfterMinutes"] as const) {
    const value = options[field];
    if (value !== null && value !== undefined && !minutesInRange(value)) {
      issues.push({
        code: "lifecycle_minutes_out_of_range",
        field,
        min: MIN_LIFECYCLE_MINUTES,
        max: MAX_LIFECYCLE_MINUTES,
      });
    }
  }
  const unpin = options.unpinAfterMinutes;
  if (unpin !== null && unpin !== undefined && options.pin !== true) {
    issues.push({ code: "unpin_requires_pin" });
  }
  return issues;
}

const after = (at: Date, minutes: number): Date => new Date(at.getTime() + minutes * MINUTE_MS);

/**
 * When each follow-up of a post runs. Times before `now` stay in the plan;
 * `delayFor` turns them into an immediate run.
 */
export function planLifecycle(
  publishAt: Date,
  options: LifecycleOptions,
  // `now` is part of the contract so callers pass one clock; times are not clamped here.
  _now: Date,
): Result<LifecyclePlan, LifecycleIssue[]> {
  const issues = validateLifecycleOptions(options);
  if (issues.length > 0) return err(issues);

  const warnings: LifecycleWarning[] = [];
  let pinAt: Date | undefined;
  let unpinAt: Date | undefined;
  let deleteAt: Date | undefined;
  let deleteReminderAt: Date | undefined;

  if (options.pin === true) pinAt = publishAt;
  const unpin = options.unpinAfterMinutes;
  if (unpin !== null && unpin !== undefined) unpinAt = after(publishAt, unpin);
  const del = options.deleteAfterMinutes;
  if (del !== null && del !== undefined) {
    if (del <= DELETE_WINDOW_MINUTES) {
      deleteAt = after(publishAt, del);
    } else {
      deleteReminderAt = after(publishAt, del);
      warnings.push("delete_after_48h_reminder");
    }
  }
  // A deleted message cannot stay pinned; a reminder leaves the message in place.
  if (unpinAt && deleteAt && unpinAt.getTime() >= deleteAt.getTime()) {
    unpinAt = undefined;
    warnings.push("unpin_after_delete_skipped");
  }

  return ok({
    ...(pinAt ? { pinAt } : {}),
    ...(unpinAt ? { unpinAt } : {}),
    ...(deleteAt ? { deleteAt } : {}),
    ...(deleteReminderAt ? { deleteReminderAt } : {}),
    warnings,
  });
}

/** Milliseconds until `at`; overdue follow-ups run at once. */
export function delayFor(at: Date, now: Date): number {
  return Math.max(0, at.getTime() - now.getTime());
}

const UNIT_MINUTES: Record<string, number> = {
  d: 1440,
  д: 1440,
  h: 60,
  ч: 60,
  m: 1,
  min: 1,
  мин: 1,
};
const DURATION_PART = /(\d+)(мин|min|[dдhчm])/gu;
const DURATION_FULL = /^(?:\d+(?:мин|min|[dдhчm]))+$/u;

/**
 * Parses `36` (hours), `36h`, `36ч`, `90m`, `90мин`, `90min`, `3d`, `3д`, `1d12h`, `1д12ч`.
 * Range checks stay in `validateLifecycleOptions`.
 */
export function parseDurationMinutes(input: string): number | null {
  const value = input.trim().toLowerCase().replace(/\s+/g, "");
  if (value === "") return null;
  if (/^\d+$/.test(value)) return Number(value) * 60;
  if (!DURATION_FULL.test(value)) return null;
  let total = 0;
  for (const match of value.matchAll(DURATION_PART)) {
    const amount = Number(match[1]);
    const unit = UNIT_MINUTES[match[2] ?? ""];
    if (unit === undefined) return null;
    total += amount * unit;
  }
  return total;
}

export type DurationKey = "posts-duration-days" | "posts-duration-hours" | "posts-duration-minutes";

/** Largest whole unit for a Fluent label: 10080 → 7 days, 2870 → 2870 minutes. */
export function formatDurationKey(minutes: number): { key: DurationKey; value: number } {
  if (minutes % 1440 === 0) return { key: "posts-duration-days", value: minutes / 1440 };
  if (minutes % 60 === 0) return { key: "posts-duration-hours", value: minutes / 60 };
  return { key: "posts-duration-minutes", value: minutes };
}

/**
 * Human unit for pin/delete preset buttons and labels (Notepost §3–4):
 * 2870 → 48 h, multiples of 60 up to 72 h (4320) stay in hours (24 h, 36 h, 48 h, 72 h),
 * multiples of 1440 from 4 d (5760) upward use days (4 d, 5 d, 10 d),
 * anything else falls back to `formatDurationKey`.
 */
export function formatPresetDurationKey(minutes: number): { key: DurationKey; value: number } {
  const normalized = minutes === DELETE_WINDOW_MINUTES ? 2880 : minutes;
  if (normalized % 60 === 0 && normalized <= 4320) {
    return { key: "posts-duration-hours", value: normalized / 60 };
  }
  return formatDurationKey(normalized);
}
