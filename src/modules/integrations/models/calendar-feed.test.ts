import { describe, expect, it } from "vitest";

import {
  EVENT_DURATION_MS,
  FEED_FILE_PATTERN,
  FEED_FUTURE_DAYS,
  FEED_PAST_DAYS,
  buildFeedEvents,
  eventSummary,
  feedWindow,
  generateFeedToken,
} from "./calendar-feed.js";

const LABELS = { busy: "Busy", regular: "Post", ad: "Advertising" } as const;
const POST = {
  postId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  kind: "regular" as const,
  status: "scheduled" as const,
  at: new Date("2026-01-10T12:00:00.000Z"),
  title: "Launch notes",
  messageLink: "https://t.me/example/42",
};

describe("calendar feed model", () => {
  it("builds summaries for every detail mode", () => {
    expect(eventSummary(POST, "busy", LABELS)).toBe("Busy");
    expect(eventSummary(POST, "type", LABELS)).toBe("Post");
    expect(eventSummary({ ...POST, kind: "ad" }, "type", LABELS)).toBe("Advertising");
    expect(eventSummary(POST, "title", LABELS)).toBe("Launch notes");
    expect(eventSummary({ ...POST, title: null }, "title", LABELS)).toBe("Busy");
  });

  it("builds stable event uids and durations", () => {
    const [event] = buildFeedEvents([POST], {
      detail: "title",
      host: "tg.example.com",
      labels: LABELS,
    });
    if (!event) throw new Error("expected one feed event");
    expect(event).toMatchObject({
      uid: `post-${POST.postId}@tg.example.com`,
      summary: "Launch notes",
      url: POST.messageLink,
    });
    expect(event?.start.toISOString()).toBe(POST.at.toISOString());
    expect(event?.end.getTime() - POST.at.getTime()).toBe(EVENT_DURATION_MS);
  });

  it("omits event urls in busy mode", () => {
    const [event] = buildFeedEvents([POST], {
      detail: "busy",
      host: "tg.example.com",
      labels: LABELS,
    });
    expect(event?.url).toBeUndefined();
  });

  it("returns the minus thirty plus ninety day window", () => {
    const now = new Date("2026-02-15T10:00:00.000Z");
    const window = feedWindow(now);
    expect(window.to.getTime() - window.from.getTime()).toBe(
      (FEED_PAST_DAYS + FEED_FUTURE_DAYS) * 24 * 60 * 60 * 1000,
    );
    expect(window.from.toISOString()).toBe("2026-01-16T10:00:00.000Z");
    expect(window.to.toISOString()).toBe("2026-05-16T10:00:00.000Z");
  });

  it("generates 43 character base64url tokens and validates only token.ics names", () => {
    const token = generateFeedToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(FEED_FILE_PATTERN.test(`${token}.ics`)).toBe(true);
    expect(FEED_FILE_PATTERN.test(`${token.slice(1)}.ics`)).toBe(false);
    expect(FEED_FILE_PATTERN.test(`${token}/x.ics`)).toBe(false);
  });
});
