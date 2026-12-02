import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import { aiJob, type AiJobDeps } from "./ai-job.js";

/** Integrations jobs; later integration features append their registrations here. */
export function integrationsJobs(deps: AiJobDeps): JobRegistration[] {
  return [aiJob(deps)];
}
