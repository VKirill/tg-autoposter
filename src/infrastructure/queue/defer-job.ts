import { DelayedError, type Job } from "bullmq";

/**
 * Moves the running job back to delayed for `waitMs` and stops the processor.
 * Throwing `DelayedError` tells BullMQ the move was intended, so no attempt is
 * consumed. Requires the worker token passed to the processor.
 */
export async function deferJob(
  job: Job,
  token: string | undefined,
  waitMs: number,
): Promise<never> {
  if (token === undefined) throw new Error("deferJob requires the worker token");
  await job.moveToDelayed(Date.now() + Math.max(50, Math.ceil(waitMs)), token);
  throw new DelayedError();
}
