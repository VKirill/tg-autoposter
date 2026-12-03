import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import { aiJob, type AiJobDeps } from "./ai-job.js";
import {
  calendarNightlyJob,
  calendarSyncLinkJob,
  calendarSyncPostJob,
  type CalendarSyncJobDeps,
} from "./calendar-sync-job.js";
import {
  archiveCleanupJob,
  archiveImportJob,
  archiveScanJob,
  type ArchiveJobDeps,
} from "./archive-import-job.js";
import { notionImportJob, type NotionImportJobDeps } from "./notion-import-job.js";
import { sheetsNightlyJob, sheetsSyncJob, type SheetsSyncJobDeps } from "./sheets-sync-job.js";

export type IntegrationsJobsDeps = AiJobDeps &
  SheetsSyncJobDeps &
  CalendarSyncJobDeps &
  NotionImportJobDeps &
  ArchiveJobDeps;

/** Integrations jobs; every feature shares the `integrations` queue and dispatches by name. */
export function integrationsJobs(deps: IntegrationsJobsDeps): JobRegistration[] {
  return [
    aiJob(deps),
    sheetsSyncJob(deps),
    sheetsNightlyJob(deps),
    calendarSyncPostJob(deps),
    calendarSyncLinkJob(deps),
    calendarNightlyJob(deps),
    notionImportJob(deps),
    archiveScanJob(deps),
    archiveImportJob(deps),
    archiveCleanupJob(deps),
  ];
}
