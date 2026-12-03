import type { BackoffOptions, Job, Queue } from "bullmq";

import { assertValidJobId } from "./job-ids.js";

export type ScheduleJobStatus = "scheduled" | "replaced" | "active";

export interface ScheduleJobOptions {
  readonly jobId: string;
  readonly delayMs: number;
  readonly attempts?: number;
  readonly backoff?: BackoffOptions;
}

/** States whose job had not run yet; replacing them is a reschedule. */
const PENDING_STATES = new Set(["waiting", "delayed", "prioritized", "waiting-children", "paused"]);

type RemoveOutcome =
  { readonly kind: "removed"; readonly state: string } | { readonly kind: "active" };

async function removeUnlessActive(job: Job): Promise<RemoveOutcome> {
  const state = await job.getState();
  if (state === "active") return { kind: "active" };
  try {
    await job.remove();
  } catch (error) {
    // The job may have been picked up between getState and remove.
    if ((await job.getState()) === "active") return { kind: "active" };
    throw error;
  }
  return { kind: "removed", state };
}

/**
 * Adds a job with a deterministic id, replacing a waiting or delayed job with
 * the same id. BullMQ ignores `add` with an existing id, so the old job is
 * removed first. An active job is left untouched and reported as `active`.
 */
export async function scheduleJob<D, R, N extends string>(
  queue: Queue<D, R, N>,
  name: N,
  data: D,
  options: ScheduleJobOptions,
): Promise<{ status: ScheduleJobStatus; jobId: string }> {
  const { jobId } = options;
  assertValidJobId(jobId);
  const delay = Math.max(0, Math.round(options.delayMs));
  const attempts = options.attempts ? { attempts: options.attempts } : {};
  const backoff = options.backoff ? { backoff: options.backoff } : {};

  let status: ScheduleJobStatus = "scheduled";
  const existing = (await queue.getJob(jobId)) as Job | undefined;
  if (existing) {
    const outcome = await removeUnlessActive(existing);
    if (outcome.kind === "active") return { status: "active", jobId };
    status = PENDING_STATES.has(outcome.state) ? "replaced" : "scheduled";
  }

  // Queue generics make `add` hard to call generically; the types above already constrain inputs.
  await (queue as unknown as Queue).add(name, data, { jobId, delay, ...attempts, ...backoff });
  return { status, jobId };
}

/** Removes a waiting, delayed, completed or failed job; never touches an active one. */
export async function removeJob(
  queue: Queue,
  jobId: string,
): Promise<"removed" | "missing" | "active"> {
  assertValidJobId(jobId);
  const existing = (await queue.getJob(jobId)) as Job | undefined;
  if (!existing) return "missing";
  const outcome = await removeUnlessActive(existing);
  return outcome.kind;
}
