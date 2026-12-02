import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import { createBotRateLimiter } from "../../../infrastructure/queue/index.js";
import { createApproveJobHandler, type ApproveJobDeps } from "./approve-job.js";
import { createWelcomeJobHandler, type WelcomeJobDeps } from "./welcome-job.js";

export type AudienceJobsDeps = Omit<WelcomeJobDeps, "rateLimiter" | "channels"> & ApproveJobDeps;

/** BullMQ handlers of the audience module; Task 46 adds the broadcast job. */
export function audienceJobs(deps: AudienceJobsDeps): JobRegistration[] {
  const rateLimiter = createBotRateLimiter({
    redis: deps.redis,
    botRatePerSecond: 25,
    logger: deps.logger,
  });
  return [
    {
      queue: "audience",
      name: "welcome",
      handle: createWelcomeJobHandler({ ...deps, rateLimiter }),
    },
    {
      queue: "audience",
      name: "approve",
      handle: createApproveJobHandler(deps),
    },
  ];
}
