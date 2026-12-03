import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import { aiJob, type AiJobDeps } from "./ai-job.js";
import { sheetsNightlyJob, sheetsSyncJob, type SheetsSyncJobDeps } from "./sheets-sync-job.js";

export type IntegrationsJobsDeps = AiJobDeps & SheetsSyncJobDeps;

/** Integrations jobs; every feature shares the `integrations` queue and dispatches by name. */
export function integrationsJobs(deps: IntegrationsJobsDeps): JobRegistration[] {
  return [aiJob(deps), sheetsSyncJob(deps), sheetsNightlyJob(deps)];
}
