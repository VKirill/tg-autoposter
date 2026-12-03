import { describe, expect, it } from "vitest";

import { mergeDefaults, normalizeOptions } from "./post-options.js";

describe("mergeDefaults", () => {
  it("applies channel defaults to a fresh post", () => {
    expect(mergeDefaults({}, { pin: true, deleteAfterMinutes: 1440, silent: true })).toEqual({
      pin: true,
      deleteAfterMinutes: 1440,
      silent: true,
    });
  });

  it("keeps a value the editor changed from the system default", () => {
    const current = { pin: true, deleteAfterMinutes: 720, silent: false };
    expect(mergeDefaults(current, { pin: false, deleteAfterMinutes: 1440, silent: true })).toEqual({
      pin: true,
      deleteAfterMinutes: 720,
      silent: true,
    });
  });

  it("turns the template off only while it is still on by default", () => {
    expect(mergeDefaults({}, { templateEnabled: false })).toEqual({ templateEnabled: false });
    expect(mergeDefaults({ templateEnabled: true }, { templateEnabled: false })).toEqual({
      templateEnabled: false,
    });
  });

  it("ignores keys that are not defaults and undefined values", () => {
    const current = { topicThreadId: 42, longFormat: "rich" as const };
    expect(mergeDefaults(current, { topicThreadId: 7, pin: undefined })).toEqual(current);
  });

  it("does not change its input", () => {
    const current = {};
    mergeDefaults(current, { pin: true });
    expect(current).toEqual({});
  });
});

describe("normalizeOptions", () => {
  it("keeps templateEnabled booleans only", () => {
    expect(normalizeOptions({ templateEnabled: false })).toEqual({ templateEnabled: false });
    expect(normalizeOptions({ templateEnabled: "no" })).toEqual({});
  });
});
