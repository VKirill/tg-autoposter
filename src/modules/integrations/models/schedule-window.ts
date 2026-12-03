export const FEED_PAST_DAYS = 30;
export const FEED_FUTURE_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

export type FeedDetail = "busy" | "type" | "title";

/** Inclusive lower/exclusive upper publication window shared by external schedule exports. */
export function feedWindow(now: Date): { from: Date; to: Date } {
  return {
    from: new Date(now.getTime() - FEED_PAST_DAYS * DAY_MS),
    to: new Date(now.getTime() + FEED_FUTURE_DAYS * DAY_MS),
  };
}
