import type { Queue } from "bullmq";

import { assertValidJobId } from "./job-ids.js";

export type SchedulerRepeat =
  { readonly everyMs: number } | { readonly pattern: string; readonly tz: string };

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
  const repeatOptions =
    "everyMs" in repeat ? { every: repeat.everyMs } : { pattern: repeat.pattern, tz: repeat.tz };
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
