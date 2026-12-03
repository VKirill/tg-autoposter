import { DateTime } from "luxon";

export const EVENT_DURATION_MS = 15 * 60_000;

export interface CalendarEventBody {
  readonly summary: string;
  readonly start: { readonly dateTime: string; readonly timeZone: string };
  readonly end: { readonly dateTime: string; readonly timeZone: string };
  readonly transparency: "opaque";
  readonly extendedProperties: { readonly private: { readonly tgap: "1" } };
}

export interface CalendarSyncPost {
  readonly postId: string;
  readonly status: "scheduled" | "publishing" | "published" | string;
  /** Already resolved publication time (`published_at` for published posts, otherwise `publish_at`). */
  readonly at?: Date | null;
  readonly publishAt?: Date | null;
  readonly publishedAt?: Date | null;
}

export interface ExistingCalendarEvent {
  readonly eventId: string;
  readonly start: Date;
}

export interface CalendarSyncPlan<TPost extends CalendarSyncPost = CalendarSyncPost> {
  readonly upserts: readonly TPost[];
  readonly deletes: readonly string[];
}

/** Google-safe stable event id: `tgap` plus the post UUID without dashes (36 base32hex characters). */
export function calendarEventId(postId: string): string {
  return `tgap${postId.replaceAll("-", "")}`;
}

function localDateTime(at: Date, timeZone: string): string {
  return DateTime.fromJSDate(at)
    .setZone(timeZone)
    .toISO({ includeOffset: false, suppressMilliseconds: true }) as string;
}

/** The public event deliberately carries only the fixed title and the publication time. */
export function buildCalendarEvent(input: {
  readonly at: Date;
  readonly timeZone: string;
  readonly title: string;
}): CalendarEventBody {
  return {
    summary: input.title,
    start: { dateTime: localDateTime(input.at, input.timeZone), timeZone: input.timeZone },
    end: {
      dateTime: localDateTime(new Date(input.at.getTime() + EVENT_DURATION_MS), input.timeZone),
      timeZone: input.timeZone,
    },
    transparency: "opaque",
    extendedProperties: { private: { tgap: "1" } },
  };
}

function publicationTime(post: CalendarSyncPost): Date | null {
  if (post.status === "published") return post.publishedAt ?? post.at ?? post.publishAt ?? null;
  return post.at ?? post.publishAt ?? null;
}

function isActive(post: CalendarSyncPost): boolean {
  return (
    ["scheduled", "publishing", "published"].includes(post.status) && publicationTime(post) !== null
  );
}

/**
 * Full-reconcile diff. `posts` are already limited to the export window by the posts API;
 * every active one is rewritten, and bot-owned events without such a post are removed.
 */
export function planCalendarSync<TPost extends CalendarSyncPost>(
  posts: readonly TPost[],
  existingEvents: readonly ExistingCalendarEvent[],
): CalendarSyncPlan<TPost> {
  const activeByEventId = new Map<string, TPost>();
  for (const post of posts) {
    if (!isActive(post)) continue;
    activeByEventId.set(calendarEventId(post.postId), post);
  }
  return {
    upserts: [...activeByEventId.values()],
    deletes: existingEvents.flatMap((event) =>
      activeByEventId.has(event.eventId) ? [] : [event.eventId],
    ),
  };
}
