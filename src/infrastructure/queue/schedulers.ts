import type { Queue } from "bullmq";

import { assertValidJobId } from "./job-ids.js";

export type SchedulerRepeat = (
  { readonly everyMs: number } | { readonly pattern: string; readonly tz: string }
) & {
  /** First run not before this time. */
  readonly startDate?: Date;
  /** No runs after this time. */
  readonly endDate?: Date;
};

export interface SchedulerTemplate<D> {
  readonly name: string;
  readonly data: D;
  readonly opts?: { readonly attempts?: number };
}

/** Creates or updates a job scheduler (`repeat-<postId>`, `maintenance-<name>`). */
export async function upsertScheduler<D>(
  queue: Queue<D>,
  schedulerId: string,
  repeat: SchedulerRepeat,
  template: SchedulerTemplate<D>,
): Promise<void> {
  assertValidJobId(schedulerId);
  const bounds = {
    ...(repeat.startDate ? { startDate: repeat.startDate } : {}),
    ...(repeat.endDate ? { endDate: repeat.endDate } : {}),
  };
  const repeatOptions =
    "everyMs" in repeat
      ? { every: repeat.everyMs, ...bounds }
      : { pattern: repeat.pattern, tz: repeat.tz, ...bounds };
  await (queue as unknown as Queue).upsertJobScheduler(schedulerId, repeatOptions, {
    name: template.name,
    data: template.data,
    ...(template.opts ? { opts: { ...template.opts } } : {}),
  });
}

/** True when a scheduler was removed, false when none existed. */
export function removeScheduler(queue: Queue, schedulerId: string): Promise<boolean> {
  return queue.removeJobScheduler(schedulerId);
}
