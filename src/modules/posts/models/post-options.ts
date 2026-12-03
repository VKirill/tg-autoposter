import { parseStoredRepeat, type RepeatRule } from "./repeat-rule.js";

/** Per-post publishing options. Phase 4 uses `silent`, `protect`, `topicThreadId`. */
export interface PostOptions {
  pin?: boolean;
  unpinAfterMinutes?: number | null;
  deleteAfterMinutes?: number | null;
  silent?: boolean;
  protect?: boolean;
  topicThreadId?: number | null;
  /** Absent means `"none"`. */
  longFormat?: "none" | "link_preview" | "rich";
  /** Recurring series rule on a parent post; children always carry null. */
  repeat?: RepeatRule | null;
  /** Apply the channel template (signature, buttons, reactions). Absent means true. */
  templateEnabled?: boolean;
}

/** Options a new post starts with; `mergeDefaults` replaces only these values. */
export const SYSTEM_DEFAULT_OPTIONS = {
  pin: false,
  unpinAfterMinutes: null,
  deleteAfterMinutes: null,
  silent: false,
  protect: false,
  templateEnabled: true,
} as const;

type DefaultKey = keyof typeof SYSTEM_DEFAULT_OPTIONS;
const DEFAULT_KEYS = Object.keys(SYSTEM_DEFAULT_OPTIONS) as DefaultKey[];

/**
 * Applies channel defaults: a key is replaced only while it still holds the
 * system default, so a choice the editor made explicitly survives.
 */
export function mergeDefaults(current: PostOptions, defaults: Partial<PostOptions>): PostOptions {
  const merged: PostOptions = { ...current };
  for (const key of DEFAULT_KEYS) {
    if (!(key in defaults) || defaults[key] === undefined) continue;
    const value = current[key] ?? SYSTEM_DEFAULT_OPTIONS[key];
    if (value !== SYSTEM_DEFAULT_OPTIONS[key]) continue;
    (merged as Record<DefaultKey, unknown>)[key] = defaults[key];
  }
  return merged;
}

const LONG_FORMATS = new Set(["none", "link_preview", "rich"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function minutesOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Keeps known keys with the right types and drops everything else. */
export function normalizeOptions(raw: unknown): PostOptions {
  if (!isRecord(raw)) return {};
  const options: PostOptions = {};
  if (typeof raw.pin === "boolean") options.pin = raw.pin;
  if (typeof raw.silent === "boolean") options.silent = raw.silent;
  if (typeof raw.protect === "boolean") options.protect = raw.protect;
  const unpin = minutesOrNull(raw.unpinAfterMinutes);
  if (unpin !== undefined) options.unpinAfterMinutes = unpin;
  const del = minutesOrNull(raw.deleteAfterMinutes);
  if (del !== undefined) options.deleteAfterMinutes = del;
  if (raw.topicThreadId === null) options.topicThreadId = null;
  else if (typeof raw.topicThreadId === "number" && Number.isInteger(raw.topicThreadId)) {
    options.topicThreadId = raw.topicThreadId;
  }
  if (typeof raw.longFormat === "string" && LONG_FORMATS.has(raw.longFormat)) {
    options.longFormat = raw.longFormat as PostOptions["longFormat"];
  }
  if ("repeat" in raw) options.repeat = parseStoredRepeat(raw.repeat);
  if (typeof raw.templateEnabled === "boolean") options.templateEnabled = raw.templateEnabled;
  return options;
}
