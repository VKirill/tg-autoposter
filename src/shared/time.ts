/** Injectable clock so time-based rules can be tested deterministically. */
export interface Clock {
  now(): Date;
  nowMs(): number;
}

export const systemClock: Clock = {
  now: () => new Date(),
  nowMs: () => Date.now(),
};

export interface ManualClock extends Clock {
  set(time: Date | number): void;
  advance(ms: number): void;
}

/** Clock for tests: starts at `start` and moves only when told to. */
export function createManualClock(start: Date | number = 0): ManualClock {
  let current = typeof start === "number" ? start : start.getTime();
  return {
    now: () => new Date(current),
    nowMs: () => current,
    set: (time) => {
      current = typeof time === "number" ? time : time.getTime();
    },
    advance: (ms) => {
      current += ms;
    },
  };
}

export const SECOND_MS = 1_000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
