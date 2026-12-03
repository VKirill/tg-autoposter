import type { FeedDetail } from "./schedule-window.js";

export const SHEET_COLUMNS = 6;
export const SHEET_MAX_DATA_ROWS = 5_000;

/** A feed post joined with the channel presentation needed by spreadsheet rows. */
export interface FeedPostWithChannel {
  readonly postId: string;
  readonly kind: "regular" | "ad";
  readonly status: "scheduled" | "publishing" | "published";
  readonly at: Date;
  readonly title: string | null;
  readonly channelTitle: string;
  readonly channelTimezone: string;
}

export interface SheetRowLabels {
  /** Six column titles: date, time, channel, type, status, title. */
  readonly header: readonly string[];
  readonly busy: string;
  readonly regular: string;
  readonly ad: string;
  readonly statuses: Readonly<Record<"scheduled" | "publishing" | "published", string>>;
}

export interface BuildSheetRowsOptions {
  readonly detail: FeedDetail;
  readonly labels: SheetRowLabels;
  formatDate(at: Date, timeZone: string): string;
  formatTime(at: Date, timeZone: string): string;
}

export interface SheetRowsResult {
  readonly rows: string[][];
  readonly truncated: boolean;
}

/** Builds the fixed six-column content-plan table; pure except for injected date formatters. */
export function buildSheetRows(
  posts: readonly FeedPostWithChannel[],
  options: BuildSheetRowsOptions,
): SheetRowsResult {
  const header = [...options.labels.header.slice(0, SHEET_COLUMNS)];
  while (header.length < SHEET_COLUMNS) header.push("");
  const sorted = [...posts].sort((a, b) => a.at.getTime() - b.at.getTime());
  const visible = sorted.slice(0, SHEET_MAX_DATA_ROWS);
  const rows = [
    header,
    ...visible.map((post) => [
      options.formatDate(post.at, post.channelTimezone),
      options.formatTime(post.at, post.channelTimezone),
      post.channelTitle,
      options.detail === "busy"
        ? options.labels.busy
        : post.kind === "ad"
          ? options.labels.ad
          : options.labels.regular,
      options.labels.statuses[post.status],
      options.detail === "title" ? (post.title ?? "") : "",
    ]),
  ];
  return { rows, truncated: sorted.length > visible.length };
}
