export interface AnnouncementProgressState {
  readonly lastEditAt: number;
  /** Integer percent of the last rendered progress message. */
  readonly lastPercent: number;
}

export interface AnnouncementProgressNow {
  readonly now: number;
  readonly done: number;
  readonly total: number;
}

/** Edits at every new 10% step, at most once in three seconds, and always at the end. */
export function shouldEditProgress(
  last: AnnouncementProgressState,
  current: AnnouncementProgressNow,
): boolean {
  if (current.done === current.total) return true;
  if (current.total <= 0) return false;
  const decile = Math.floor((current.done * 10) / current.total);
  return decile > last.lastPercent / 10 && current.now - last.lastEditAt >= 3_000;
}
