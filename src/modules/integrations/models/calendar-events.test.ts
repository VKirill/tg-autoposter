import { describe, expect, it } from "vitest";

import {
  EVENT_DURATION_MS,
  buildCalendarEvent,
  calendarEventId,
  planCalendarSync,
} from "./calendar-events.js";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const AT = new Date("2026-01-10T09:30:00.000Z");

describe("calendarEventId", () => {
  it("is tgap plus 32 lowercase hex characters accepted as a Google event id", () => {
    const id = calendarEventId(UUID);
    expect(id).toBe(`tgap${UUID.replaceAll("-", "")}`);
    expect(id).toMatch(/^tgap[0-9a-f]{32}$/);
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(id).toHaveLength(36);
  });
});

describe("buildCalendarEvent", () => {
  it("contains exactly the fixed title, start/end and ownership marker", () => {
    const event = buildCalendarEvent({ at: AT, timeZone: "Europe/Moscow", title: "ПОСТ" });
    expect(Object.keys(event).sort()).toEqual([
      "end",
      "extendedProperties",
      "start",
      "summary",
      "transparency",
    ]);
    expect(event).toMatchObject({
      summary: "ПОСТ",
      transparency: "opaque",
      extendedProperties: { private: { tgap: "1" } },
    });
    expect(event).not.toHaveProperty("description");
    expect(event).not.toHaveProperty("location");
    expect(event).not.toHaveProperty("source");
  });

  it("ends fifteen minutes after start in the channel time zone", () => {
    const event = buildCalendarEvent({ at: AT, timeZone: "Europe/Moscow", title: "ПОСТ" });
    expect(event.start).toEqual({ dateTime: "2026-01-10T12:30:00", timeZone: "Europe/Moscow" });
    expect(event.end).toEqual({ dateTime: "2026-01-10T12:45:00", timeZone: "Europe/Moscow" });
    expect(EVENT_DURATION_MS).toBe(15 * 60_000);
  });
});

describe("planCalendarSync", () => {
  const scheduled = { postId: UUID, status: "scheduled", at: AT };
  const published = {
    postId: "11111111-1111-1111-1111-111111111111",
    status: "published",
    publishAt: new Date("2026-01-10T10:00:00.000Z"),
    publishedAt: new Date("2026-01-10T10:02:00.000Z"),
  };

  it("upserts active posts and deletes own events without such a post", () => {
    const orphan = "tgapffffffffffffffffffffffffffffffff";
    const plan = planCalendarSync(
      [scheduled, published],
      [
        { eventId: calendarEventId(scheduled.postId), start: AT },
        { eventId: orphan, start: AT },
      ],
    );
    expect(plan.upserts).toEqual([scheduled, published]);
    expect(plan.deletes).toEqual([orphan]);
  });

  it("ignores posts outside the active publication statuses", () => {
    const cancelled = { postId: UUID, status: "cancelled", at: AT };
    const plan = planCalendarSync([cancelled], []);
    expect(plan.upserts).toEqual([]);
  });

  it("uses published_at as the publication time of published posts", () => {
    expect(planCalendarSync([published], []).upserts[0]).toBe(published);
    expect(published.publishedAt?.toISOString()).toBe("2026-01-10T10:02:00.000Z");
  });
});
