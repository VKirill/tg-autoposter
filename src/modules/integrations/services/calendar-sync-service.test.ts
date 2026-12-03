import { describe, expect, it } from "vitest";

import { parseCalendarId } from "./calendar-sync-service.js";

describe("parseCalendarId", () => {
  it("accepts bare Google calendar ids", () => {
    expect(parseCalendarId("team@group.calendar.google.com")).toBe(
      "team@group.calendar.google.com",
    );
    expect(parseCalendarId("owner@gmail.com")).toBe("owner@gmail.com");
  });

  it("accepts Google Calendar links with a src parameter", () => {
    expect(
      parseCalendarId(
        "https://calendar.google.com/calendar/embed?src=team%40group.calendar.google.com&ctz=Europe%2FMoscow",
      ),
    ).toBe("team@group.calendar.google.com");
  });

  it("decodes legacy cid links", () => {
    const cid = Buffer.from("owner@gmail.com", "utf8")
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    expect(parseCalendarId(`https://calendar.google.com/calendar?cid=${cid}`)).toBe(
      "owner@gmail.com",
    );
  });

  it("rejects other hosts and garbage", () => {
    expect(parseCalendarId("https://example.com/calendar?src=owner%40gmail.com")).toBeNull();
    expect(parseCalendarId("not a calendar")).toBeNull();
    expect(parseCalendarId("https://calendar.google.com/calendar?cid=%%%")).toBeNull();
  });
});
