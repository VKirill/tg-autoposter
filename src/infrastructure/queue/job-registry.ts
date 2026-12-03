import type { Job, Processor } from "bullmq";

import type { Logger } from "../logger/index.js";
import type { QueueName } from "./queue-names.js";
import type { SchedulerRepeat } from "./schedulers.js";

/** One job handler a module contributes to a queue. */
export interface JobRegistration {
  readonly queue: QueueName;
  readonly name: string;
  handle(job: Job, token: string | undefined): Promise<unknown>;
}

/** A recurring job a module asks the worker to keep scheduled. */
export interface SchedulerRegistration {
  readonly queue: QueueName;
  readonly schedulerId: string;
  readonly repeat: SchedulerRepeat;
  readonly jobName: string;
}

/**
 * One processor per queue that dispatches by `job.name`, so many modules can
 * share one queue. Duplicate names throw at creation; unknown names fail the job.
 */
export function createDispatchingProcessor(
  queue: QueueName,
  registrations: readonly JobRegistration[],
  logger: Logger,
): Processor {
  const handlers = new Map<string, JobRegistration>();
  for (const registration of registrations) {
    if (registration.queue !== queue) continue;
    if (handlers.has(registration.name)) {
      throw new Error(`duplicate job handler ${queue}/${registration.name}`);
    }
    handlers.set(registration.name, registration);
  }
  logger.debug({ queue, jobs: [...handlers.keys()].sort() }, "job handlers registered");

  return async (job, token) => {
    const registration = handlers.get(job.name);
    if (!registration) throw new Error(`unknown job ${queue}/${job.name}`);
    return registration.handle(job, token);
  };
}
