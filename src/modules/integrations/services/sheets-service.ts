import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { Database } from "../../../infrastructure/db/index.js";
import type { SheetsClient, SheetsError } from "../../../infrastructure/google/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DomainError,
  TimeoutError,
  err,
  ok,
  tenantLogContext,
  withTimeout,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, TenantDirectory } from "../../channels/index.js";
import type { ScheduleChangedEvent } from "../../posts/index.js";
import type { FeedDetail } from "../models/schedule-window.js";
import { sheetLinkRepository } from "../repositories/sheet-link-repository.js";
import type { SheetLinkRow } from "../schema.js";

export const SHEETS_SYNC_JOB = "sheets-sync";
export const SHEETS_NIGHTLY_JOB = "sheets-nightly";
export const SHEETS_NIGHTLY_SCHEDULER_ID = "maintenance-sheets-nightly";
export const SHEETS_SYNC_DELAY_MS = 60_000;
const VERIFY_TIMEOUT_MS = 7_000;
const DIRTY_TTL_SECONDS = 600;

export interface SheetsSyncJobData {
  readonly linkId: string;
}

export interface ConnectSheetInput {
  readonly spreadsheetInput: string;
  readonly channelId: string | null;
  readonly detail: FeedDetail;
}

export interface SheetsService {
  isEnabled(): boolean;
  serviceAccountEmail(): string | null;
  parseSpreadsheetId(input: string): string | null;
  connect(
    tenant: TenantContext,
    input: ConnectSheetInput,
  ): Promise<Result<SheetLinkRow, DomainError>>;
  list(tenant: TenantContext): Promise<SheetLinkRow[]>;
  setDetail(
    tenant: TenantContext,
    linkNumber: number,
    detail: FeedDetail,
  ): Promise<Result<SheetLinkRow, DomainError>>;
  remove(tenant: TenantContext, linkNumber: number): Promise<Result<void, DomainError>>;
  syncNow(tenant: TenantContext, linkNumber: number): Promise<Result<void, DomainError>>;
  /** Posts-module listener: debounces schedule changes into one delayed sync per link. */
  markDirty(event: ScheduleChangedEvent): Promise<void>;
}

export interface SheetsServiceDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly integrationsQueue: Queue;
  readonly sheetsClient: SheetsClient | undefined;
  readonly serviceAccountEmail: string | undefined;
  readonly channels: Pick<
    ChannelsApi,
    "requirePermission" | "listChannelsWithPermission" | "listChannels" | "getChannel"
  >;
  readonly directory: Pick<TenantDirectory, "nextTenantNumber" | "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export function parseSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  const fromUrl = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(trimmed)?.[1];
  if (fromUrl) return fromUrl;
  return /^[a-zA-Z0-9_-]{20,}$/.test(trimmed) ? trimmed : null;
}

export function sheetsDirtyKey(linkId: string): string {
  return `integrations:sheets:dirty:${linkId}`;
}

export function sheetsNotifiedKey(linkId: string): string {
  return `integrations:sheets:notified:${linkId}`;
}

function disabledError(): DomainError {
  return new DomainError("sheets_disabled", "integrations-sheets-disabled");
}

function badLinkError(): DomainError {
  return new DomainError("sheets_bad_link", "integrations-sheets-bad-link");
}

function accessError(email: string): DomainError {
  return new DomainError("sheets_no_access", "integrations-sheets-no-access", { email });
}

function sheetNotFoundError(): DomainError {
  return new DomainError("sheets_not_found", "integrations-sheets-not-found");
}

function genericError(): DomainError {
  return new DomainError("sheets_unavailable", "common-error-generic");
}

function isSheetsError(error: unknown): error is SheetsError {
  return error instanceof Error && error.name === "SheetsError" && "code" in error;
}

/** Google Sheets connection and debounce policy; actual writing happens in the sync job. */
export function createSheetsService(deps: SheetsServiceDeps): SheetsService {
  const log = deps.logger.child({ component: "sheets" });

  function enabled(): boolean {
    return deps.sheetsClient !== undefined && deps.serviceAccountEmail !== undefined;
  }

  async function authorize(
    tenant: TenantContext,
    channelId: string | null,
  ): Promise<Result<void, DomainError>> {
    if (channelId === null) {
      if (tenant.role === "owner" || tenant.role === "admin") return ok(undefined);
      return err(new DomainError("sheets_forbidden", "common-error-forbidden"));
    }
    const permission = await deps.channels.requirePermission(tenant, channelId, "manage_channel");
    if (!permission.ok) return err(permission.error);
    return ok(undefined);
  }

  async function authorizeLink(
    tenant: TenantContext,
    link: SheetLinkRow,
  ): Promise<Result<void, DomainError>> {
    return authorize(tenant, link.channelId);
  }

  async function scheduleSync(linkId: string, delayMs: number) {
    const scheduled = await scheduleJob(
      deps.integrationsQueue,
      SHEETS_SYNC_JOB,
      { linkId } satisfies SheetsSyncJobData,
      {
        jobId: jobIdFor(SHEETS_SYNC_JOB, linkId),
        delayMs,
        attempts: 5,
        backoff: { type: "exponential", delay: 2_000 },
      },
    );
    log.debug({ linkId, delayMs }, "sheets sync scheduled");
    return scheduled;
  }

  async function connectError(error: unknown, email: string): Promise<DomainError> {
    if (isSheetsError(error)) {
      if (error.code === "sheets_forbidden") return accessError(email);
      if (error.code === "sheets_not_found") return sheetNotFoundError();
    }
    if (error instanceof TimeoutError) return genericError();
    return genericError();
  }

  return {
    isEnabled: enabled,
    serviceAccountEmail: () => deps.serviceAccountEmail ?? null,
    parseSpreadsheetId,

    async connect(tenant, input) {
      if (!enabled() || !deps.sheetsClient || !deps.serviceAccountEmail) {
        return err(disabledError());
      }
      const permission = await authorize(tenant, input.channelId);
      if (!permission.ok) return permission;
      const spreadsheetId = parseSpreadsheetId(input.spreadsheetInput);
      if (!spreadsheetId) return err(badLinkError());

      let spreadsheet;
      try {
        spreadsheet = await withTimeout(
          deps.sheetsClient.getSpreadsheet(spreadsheetId),
          VERIFY_TIMEOUT_MS,
          "verify spreadsheet",
        );
      } catch (error) {
        return err(await connectError(error, deps.serviceAccountEmail));
      }

      const locale = await deps.directory.getUserLocale(tenant.actorTelegramId);
      const sheetTitle = deps.i18n.t(locale, "integrations-sheets-tab");
      try {
        if (!spreadsheet.sheets.some((sheet) => sheet.title === sheetTitle)) {
          await deps.sheetsClient.addSheet(spreadsheetId, sheetTitle);
        }
      } catch (error) {
        return err(await connectError(error, deps.serviceAccountEmail));
      }

      const link = await deps.db.transaction(async (tx) => {
        const number = await deps.directory.nextTenantNumber(tx, tenant.tenantId, "sheet_link");
        return sheetLinkRepository.insert(tx, {
          tenantId: tenant.tenantId,
          number,
          botId: tenant.botId,
          channelId: input.channelId,
          spreadsheetId,
          spreadsheetTitle: spreadsheet.title,
          sheetTitle,
          detail: input.detail,
          createdBy: tenant.actorTelegramId,
        });
      });
      await scheduleSync(link.id, 0);
      log.info(
        {
          ...tenantLogContext(tenant),
          linkId: link.id,
          spreadsheetId,
          channelId: input.channelId,
        },
        "sheets link connected",
      );
      return ok(link);
    },

    async list(tenant) {
      return sheetLinkRepository.listByTenant(deps.db, tenant.tenantId);
    },

    async setDetail(tenant, linkNumber, detail) {
      const link = await sheetLinkRepository.findByNumber(deps.db, tenant.tenantId, linkNumber);
      if (!link) return err(new DomainError("sheets_link_not_found", "common-error-not-found"));
      const permission = await authorizeLink(tenant, link);
      if (!permission.ok) return permission;
      const updated = await sheetLinkRepository.setDetail(
        deps.db,
        tenant.tenantId,
        link.id,
        detail,
      );
      if (!updated) return err(new DomainError("sheets_link_not_found", "common-error-not-found"));
      const scheduled = await scheduleSync(updated.id, 0);
      if (scheduled.status === "active") {
        await deps.redis.set(sheetsDirtyKey(updated.id), "1", "EX", DIRTY_TTL_SECONDS);
      }
      return ok(updated);
    },

    async remove(tenant, linkNumber) {
      const link = await sheetLinkRepository.findByNumber(deps.db, tenant.tenantId, linkNumber);
      if (!link) return err(new DomainError("sheets_link_not_found", "common-error-not-found"));
      const permission = await authorizeLink(tenant, link);
      if (!permission.ok) return permission;
      const removed = await sheetLinkRepository.remove(deps.db, tenant.tenantId, link.id);
      if (!removed) return err(new DomainError("sheets_link_not_found", "common-error-not-found"));
      log.info(
        { ...tenantLogContext(tenant), linkId: link.id, spreadsheetId: link.spreadsheetId },
        "sheets link removed",
      );
      return ok(undefined);
    },

    async syncNow(tenant, linkNumber) {
      if (!enabled()) return err(disabledError());
      const link = await sheetLinkRepository.findByNumber(deps.db, tenant.tenantId, linkNumber);
      if (!link) return err(new DomainError("sheets_link_not_found", "common-error-not-found"));
      const permission = await authorizeLink(tenant, link);
      if (!permission.ok) return permission;
      const scheduled = await scheduleSync(link.id, 0);
      if (scheduled.status === "active") {
        await deps.redis.set(sheetsDirtyKey(link.id), "1", "EX", DIRTY_TTL_SECONDS);
      }
      return ok(undefined);
    },

    async markDirty(event) {
      if (!enabled()) return;
      const links = await sheetLinkRepository.listAffectedByChannel(
        deps.db,
        event.tenantId,
        event.channelId,
      );
      for (const link of links) {
        const jobId = jobIdFor(SHEETS_SYNC_JOB, link.id);
        const job = await deps.integrationsQueue.getJob(jobId);
        const state = job ? await job.getState() : null;
        if (state === "delayed" || state === "waiting") continue;
        if (state === "active") {
          await deps.redis.set(sheetsDirtyKey(link.id), "1", "EX", DIRTY_TTL_SECONDS);
          log.debug(
            { tenantId: event.tenantId, linkId: link.id, channelId: event.channelId },
            "sheets sync marked dirty",
          );
          continue;
        }
        await scheduleSync(link.id, SHEETS_SYNC_DELAY_MS);
      }
    },
  };
}
