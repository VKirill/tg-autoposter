import { describe, expect, it } from "vitest";

import { HOUR_MS, MINUTE_MS } from "../../../shared/index.js";
import {
  DELETE_PRESETS_MINUTES,
  DELETE_WINDOW_MINUTES,
  MAX_LIFECYCLE_MINUTES,
  MIN_LIFECYCLE_MINUTES,
  PIN_PRESETS_MINUTES,
  delayFor,
  formatDurationKey,
  formatPresetDurationKey,
  parseDurationMinutes,
  planLifecycle,
  type LifecycleOptions,
  type LifecyclePlan,
} from "./post-lifecycle.js";

const PUBLISH_AT = new Date("2026-03-01T10:00:00Z");
const NOW = new Date("2026-03-01T09:00:00Z");
const plus = (minutes: number) => new Date(PUBLISH_AT.getTime() + minutes * MINUTE_MS);

function plan(options: LifecycleOptions): LifecyclePlan {
  const result = planLifecycle(PUBLISH_AT, options, NOW);
  if (!result.ok) throw new Error(`unexpected issues ${JSON.stringify(result.error)}`);
  return result.value;
}

describe("planLifecycle", () => {
  it("returns an empty plan without options", () => {
    expect(plan({})).toEqual({ warnings: [] });
    expect(plan({ pin: false, unpinAfterMinutes: null, deleteAfterMinutes: null })).toEqual({
      warnings: [],
    });
  });

  it("pins at publish time", () => {
    expect(plan({ pin: true })).toEqual({ pinAt: PUBLISH_AT, warnings: [] });
  });

  it("unpins after the given minutes", () => {
    expect(plan({ pin: true, unpinAfterMinutes: 720 })).toEqual({
      pinAt: PUBLISH_AT,
      unpinAt: new Date(PUBLISH_AT.getTime() + 12 * HOUR_MS),
      warnings: [],
    });
  });

  it("rejects unpin without pin", () => {
    const result = planLifecycle(PUBLISH_AT, { pin: false, unpinAfterMinutes: 720 }, NOW);
    expect(result).toEqual({ ok: false, error: [{ code: "unpin_requires_pin" }] });
  });

  it("deletes inside the 47 h 50 min window", () => {
    expect(plan({ deleteAfterMinutes: DELETE_WINDOW_MINUTES })).toEqual({
      deleteAt: plus(2870),
      warnings: [],
    });
  });

  it.each([2871, 2880, 4320, 10080])(
    "turns a delete after %i minutes into a reminder",
    (minutes) => {
      expect(plan({ deleteAfterMinutes: minutes })).toEqual({
        deleteReminderAt: plus(minutes),
        warnings: ["delete_after_48h_reminder"],
      });
    },
  );

  it.each([
    ["deleteAfterMinutes", 4],
    ["deleteAfterMinutes", 43_201],
    ["deleteAfterMinutes", 12.5],
    ["unpinAfterMinutes", 4],
  ] as const)("rejects %s = %s", (field, value) => {
    const result = planLifecycle(PUBLISH_AT, { pin: true, [field]: value }, NOW);
    expect(result).toEqual({
      ok: false,
      error: [{ code: "lifecycle_minutes_out_of_range", field, min: 5, max: 43_200 }],
    });
  });

  it.each([5, 43_200])("accepts the boundary %i minutes", (minutes) => {
    expect(planLifecycle(PUBLISH_AT, { deleteAfterMinutes: minutes }, NOW).ok).toBe(true);
  });

  it("drops an unpin at or after the delete", () => {
    expect(plan({ pin: true, unpinAfterMinutes: 2880, deleteAfterMinutes: 1440 })).toEqual({
      pinAt: PUBLISH_AT,
      deleteAt: plus(1440),
      warnings: ["unpin_after_delete_skipped"],
    });
    expect(plan({ pin: true, unpinAfterMinutes: 1440, deleteAfterMinutes: 1440 }).unpinAt).toBe(
      undefined,
    );
  });

  it("keeps an unpin before the delete", () => {
    expect(plan({ pin: true, unpinAfterMinutes: 720, deleteAfterMinutes: 1440 })).toEqual({
      pinAt: PUBLISH_AT,
      unpinAt: plus(720),
      deleteAt: plus(1440),
      warnings: [],
    });
  });

  it("keeps the unpin when the delete is only a reminder", () => {
    expect(plan({ pin: true, unpinAfterMinutes: 2880, deleteAfterMinutes: 4320 })).toEqual({
      pinAt: PUBLISH_AT,
      unpinAt: plus(2880),
      deleteReminderAt: plus(4320),
      warnings: ["delete_after_48h_reminder"],
    });
  });

  it("keeps past times in the plan for a late publish", () => {
    const late = new Date(PUBLISH_AT.getTime() + 3 * HOUR_MS);
    const result = planLifecycle(PUBLISH_AT, { pin: true, deleteAfterMinutes: 60 }, late);
    expect(result.ok && result.value.deleteAt).toEqual(plus(60));
  });
});

describe("delayFor", () => {
  it("returns the remaining time or zero when overdue", () => {
    expect(delayFor(PUBLISH_AT, NOW)).toBe(HOUR_MS);
    expect(delayFor(NOW, PUBLISH_AT)).toBe(0);
  });
});

describe("presets", () => {
  it("defines 16 presets for both pin and delete within lifecycle bounds", () => {
    expect(PIN_PRESETS_MINUTES).toHaveLength(16);
    expect(DELETE_PRESETS_MINUTES).toHaveLength(16);
    for (const minutes of [...PIN_PRESETS_MINUTES, ...DELETE_PRESETS_MINUTES]) {
      expect(minutes).toBeGreaterThanOrEqual(MIN_LIFECYCLE_MINUTES);
      expect(minutes).toBeLessThanOrEqual(MAX_LIFECYCLE_MINUTES);
    }
  });

  it("keeps the delete preset inside the bot window", () => {
    expect(DELETE_PRESETS_MINUTES).toContain(DELETE_WINDOW_MINUTES);
    expect(DELETE_PRESETS_MINUTES).not.toContain(2880);
    expect(PIN_PRESETS_MINUTES).toContain(2880);
  });

  it("plans a real delete for 48 h and a reminder for 72 h, 4 d, 5 d, 10 d", () => {
    expect(plan({ deleteAfterMinutes: DELETE_WINDOW_MINUTES })).toEqual({
      deleteAt: plus(DELETE_WINDOW_MINUTES),
      warnings: [],
    });
    for (const minutes of [4320, 5760, 7200, 14400]) {
      expect(plan({ deleteAfterMinutes: minutes })).toEqual({
        deleteReminderAt: plus(minutes),
        warnings: ["delete_after_48h_reminder"],
      });
    }
  });
});

describe("parseDurationMinutes", () => {
  it.each([
    ["36", 2160],
    ["36h", 2160],
    ["36ч", 2160],
    ["90m", 90],
    ["90мин", 90],
    ["90min", 90],
    ["3d", 4320],
    ["3д", 4320],
    ["1d12h", 2160],
    ["1д12ч", 2160],
    [" 3D ", 4320],
    ["1д 12ч", 2160],
  ])("parses %j as %i minutes", (input, minutes) => {
    expect(parseDurationMinutes(input)).toBe(minutes);
  });

  it.each(["", "abc", "-5", "1.5h", "12x", "h12"])("rejects %j", (input) => {
    expect(parseDurationMinutes(input)).toBeNull();
  });
});

describe("formatDurationKey", () => {
  it.each([
    [10080, "posts-duration-days", 7],
    [720, "posts-duration-hours", 12],
    [2870, "posts-duration-minutes", 2870],
  ] as const)("formats %i minutes", (minutes, key, value) => {
    expect(formatDurationKey(minutes)).toEqual({ key, value });
  });
});

describe("formatPresetDurationKey", () => {
  it.each([
    [60, "posts-duration-hours", 1],
    [1440, "posts-duration-hours", 24],
    [2160, "posts-duration-hours", 36],
    [2870, "posts-duration-hours", 48],
    [2880, "posts-duration-hours", 48],
    [4320, "posts-duration-hours", 72],
    [5760, "posts-duration-days", 4],
    [7200, "posts-duration-days", 5],
    [14400, "posts-duration-days", 10],
    [90, "posts-duration-minutes", 90],
  ] as const)("formats preset %i minutes", (minutes, key, value) => {
    expect(formatPresetDurationKey(minutes)).toEqual({ key, value });
  });
});
