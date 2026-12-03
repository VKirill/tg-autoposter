import { describe, expect, it } from "vitest";

import { buildSheetRows, SHEET_MAX_DATA_ROWS, type SheetRowLabels } from "./sheet-rows.js";

const LABELS: SheetRowLabels = {
  header: ["Date", "Time", "Channel", "Type", "Status", "Title"],
  busy: "Busy",
  regular: "Post",
  ad: "Advertising",
  statuses: { scheduled: "scheduled", publishing: "publishing", published: "published" },
};

const base = {
  postId: "post",
  kind: "regular" as const,
  status: "scheduled" as const,
  at: new Date("2026-01-10T09:30:00.000Z"),
  title: "Launch notes",
  channelTitle: "Main",
  channelTimezone: "Europe/Moscow",
};

function options(detail: "busy" | "type" | "title") {
  return {
    detail,
    labels: LABELS,
    formatDate: (at: Date, timeZone: string) => `${timeZone}:${at.toISOString().slice(0, 10)}`,
    formatTime: (at: Date, timeZone: string) => `${timeZone}:${at.toISOString().slice(11, 16)}`,
  };
}

describe("buildSheetRows", () => {
  it("puts the localized six-column header first", () => {
    const result = buildSheetRows([], options("title"));
    expect(result.rows).toEqual([LABELS.header]);
    expect(result.truncated).toBe(false);
  });

  it("busy detail hides titles and concrete post types", () => {
    const result = buildSheetRows([{ ...base, kind: "ad" }], options("busy"));
    expect(result.rows[1]).toEqual([
      "Europe/Moscow:2026-01-10",
      "Europe/Moscow:09:30",
      "Main",
      "Busy",
      "scheduled",
      "",
    ]);
  });

  it("title detail fills column F and type detail uses regular/ad labels", () => {
    expect(buildSheetRows([base], options("title")).rows[1]?.[5]).toBe("Launch notes");
    expect(buildSheetRows([base], options("type")).rows[1]?.[3]).toBe("Post");
    expect(buildSheetRows([{ ...base, kind: "ad" }], options("type")).rows[1]?.[3]).toBe(
      "Advertising",
    );
  });

  it("passes each channel timezone to the formatters and sorts by time", () => {
    const almaty = {
      ...base,
      postId: "almaty",
      channelTitle: "Almaty",
      channelTimezone: "Asia/Almaty",
      at: new Date("2026-01-10T10:00:00.000Z"),
    };
    const moscow = { ...base, postId: "moscow", at: new Date("2026-01-10T09:00:00.000Z") };
    const result = buildSheetRows([almaty, moscow], options("type"));
    expect(result.rows[1]?.[0]).toBe("Europe/Moscow:2026-01-10");
    expect(result.rows[2]?.[0]).toBe("Asia/Almaty:2026-01-10");
    expect(result.rows[2]?.[1]).toBe("Asia/Almaty:10:00");
  });

  it("caps data rows at 5000 and reports truncation", () => {
    const posts = Array.from({ length: SHEET_MAX_DATA_ROWS + 1 }, (_, index) => ({
      ...base,
      postId: String(index),
      at: new Date(base.at.getTime() + index),
    }));
    const result = buildSheetRows(posts, options("type"));
    expect(result.rows).toHaveLength(SHEET_MAX_DATA_ROWS + 1);
    expect(result.truncated).toBe(true);
  });
});
