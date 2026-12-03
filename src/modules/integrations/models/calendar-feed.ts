import { createHash, randomBytes } from "node:crypto";

export const FEED_PAST_DAYS = 30;
export const FEED_FUTURE_DAYS = 90;
export const EVENT_DURATION_MS = 15 * 60_000;
export const FEED_FILE_PATTERN = /^([A-Za-z0-9_-]{43})\.ics$/;

const DAY_MS = 24 * 60 * 60 * 1000;

export type FeedDetail = "busy" | "type" | "title";

export interface FeedLabels {
  readonly busy: string;
  readonly regular: string;
  readonly ad: string;
}

export interface FeedEventPost {
  readonly postId: string;
  readonly kind: "regular" | "ad";
  readonly status: "scheduled" | "publishing" | "published";
  readonly at: Date;
  readonly title: string | null;
  readonly messageLink: string | null;
}

export interface FeedEvent {
  readonly uid: string;
  readonly start: Date;
  readonly end: Date;
  readonly summary: string;
  readonly url?: string;
}

/** Inclusive lower/exclusive upper publication window shared by the ICS feed and Sheets sync. */
export function feedWindow(now: Date): { from: Date; to: Date } {
  return {
    from: new Date(now.getTime() - FEED_PAST_DAYS * DAY_MS),
    to: new Date(now.getTime() + FEED_FUTURE_DAYS * DAY_MS),
  };
}

export function eventSummary(
  post: Pick<FeedEventPost, "kind" | "title">,
  detail: FeedDetail,
  labels: FeedLabels,
): string {
  if (detail === "busy") return labels.busy;
  if (detail === "type") return post.kind === "ad" ? labels.ad : labels.regular;
  return post.title ?? labels.busy;
}

/** Stable VEVENT data; clients update the same UID instead of duplicating events. */
export function buildFeedEvents(
  posts: readonly FeedEventPost[],
  options: { detail: FeedDetail; host: string; labels: FeedLabels },
): FeedEvent[] {
  return posts.map((post) => {
    const end = new Date(post.at.getTime() + EVENT_DURATION_MS);
    return {
      uid: `post-${post.postId}@${options.host}`,
      start: new Date(post.at.getTime()),
      end,
      summary: eventSummary(post, options.detail, options.labels),
      ...(options.detail !== "busy" && post.messageLink ? { url: post.messageLink } : {}),
    };
  });
}

/** 256 bits of entropy as unpadded base64url: exactly 43 URL-safe characters. */
export function generateFeedToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashFeedToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
