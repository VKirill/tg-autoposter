import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";

import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { MediaError } from "../../../infrastructure/media/errors.js";
import { downloadTelegramFile } from "../../../infrastructure/media/telegram-files.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import {
  DAY_MS,
  DomainError,
  err,
  ok,
  tenantLogContext,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import type { ExportSender } from "../models/telegram-export.js";

export const ARCHIVE_SCAN_JOB = "archive-scan";
export const ARCHIVE_IMPORT_JOB = "archive-import";
export const ARCHIVE_CLEANUP_JOB = "archive-cleanup";
export const ARCHIVE_MAX_BYTES = 20 * 1024 * 1024;
export const ARCHIVE_STATE_TTL_SECONDS = 86_400;

export interface ArchiveDocumentInput {
  readonly file_id: string;
  readonly file_name?: string;
  readonly file_size?: number;
}

export interface ArchiveScanJobData {
  readonly requestId: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly statusChatId: number;
  readonly statusMessageId: number;
}

export interface ArchiveImportJobData extends ArchiveScanJobData {
  readonly senderIndex: number;
}

export interface ArchiveCleanupJobData {
  readonly requestId: string;
}

export interface ArchiveScanState {
  readonly requestId: string;
  readonly chatId: number;
  readonly senders: readonly ExportSender[];
}

/** Ids of the scan status message; kept apart so the public scan state stays small. */
export interface ArchiveStatusState {
  readonly requestId: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly statusChatId: number;
  readonly statusMessageId: number;
}

export interface ArchiveImportService {
  acceptDocument(
    tenant: TenantContext,
    document: ArchiveDocumentInput,
  ): Promise<Result<{ requestId: string }, DomainError>>;
  chooseSender(
    tenant: TenantContext,
    requestId: string,
    senderIndex: number,
  ): Promise<Result<void, DomainError>>;
  /** The one open archive request of this user, if any. */
  getOpenScan(tenant: TenantContext): Promise<ArchiveScanState | null>;
}

export interface ArchiveImportServiceDeps {
  readonly redis: Redis;
  readonly integrationsQueue: Queue;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly mediaDir: string;
}

export function archiveFilePath(mediaDir: string, requestId: string): string {
  return path.join(mediaDir, "imports", `${requestId}.json`);
}

export function archiveScanKey(tenantId: string, telegramUserId: number): string {
  return `integrations:archive:${tenantId}:${telegramUserId}`;
}

export function archiveStatusKey(requestId: string): string {
  return `integrations:archive-status:${requestId}`;
}

function notJsonError(): DomainError {
  return new DomainError("archive_not_json", "integrations-archive-not-json");
}

function tooBigError(): DomainError {
  return new DomainError("archive_too_big", "integrations-archive-too-big");
}

function expiredError(): DomainError {
  return new DomainError("archive_expired", "integrations-archive-expired");
}

function genericError(): DomainError {
  return new DomainError("archive_unavailable", "common-error-generic");
}

function isSender(value: unknown): value is ExportSender {
  if (value === null || typeof value !== "object") return false;
  const sender = value as Partial<ExportSender>;
  return (
    typeof sender.fromId === "string" &&
    typeof sender.name === "string" &&
    typeof sender.count === "number"
  );
}

export function parseArchiveScanState(raw: string | null): ArchiveScanState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ArchiveScanState>;
    if (
      typeof value.requestId !== "string" ||
      typeof value.chatId !== "number" ||
      !Array.isArray(value.senders) ||
      !value.senders.every(isSender)
    ) {
      return null;
    }
    return { requestId: value.requestId, chatId: value.chatId, senders: value.senders };
  } catch {
    return null;
  }
}

export function parseArchiveStatusState(raw: string | null): ArchiveStatusState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ArchiveStatusState>;
    if (
      typeof value.requestId !== "string" ||
      typeof value.tenantId !== "string" ||
      typeof value.botId !== "string" ||
      typeof value.actorTelegramId !== "number" ||
      typeof value.statusChatId !== "number" ||
      typeof value.statusMessageId !== "number"
    ) {
      return null;
    }
    return {
      requestId: value.requestId,
      tenantId: value.tenantId,
      botId: value.botId,
      actorTelegramId: value.actorTelegramId,
      statusChatId: value.statusChatId,
      statusMessageId: value.statusMessageId,
    };
  } catch {
    return null;
  }
}

function tooBigMediaError(error: unknown): boolean {
  return (
    error instanceof MediaError &&
    (error.code === "file_too_big_cloud" || error.code === "file_too_big")
  );
}

async function deleteQuietly(filePath: string): Promise<void> {
  await unlink(filePath).catch(() => undefined);
}

/** Telegram archive upload acceptance and sender-choice enqueueing. */
export function createArchiveImportService(deps: ArchiveImportServiceDeps): ArchiveImportService {
  const log = deps.logger.child({ component: "archive-import" });

  async function getOpenScan(tenant: TenantContext): Promise<ArchiveScanState | null> {
    const raw = await deps.redis.get(archiveScanKey(tenant.tenantId, tenant.actorTelegramId));
    return parseArchiveScanState(raw);
  }

  return {
    getOpenScan,

    async acceptDocument(tenant, document) {
      if (!document.file_name?.toLowerCase().endsWith(".json")) return err(notJsonError());
      if (document.file_size !== undefined && document.file_size > ARCHIVE_MAX_BYTES) {
        return err(tooBigError());
      }
      const handle = await deps.getBotApi(tenant.botId);
      if (!handle) return err(genericError());

      const requestId = randomUUID();
      await mkdir(path.join(deps.mediaDir, "imports"), { recursive: true });
      const filePath = archiveFilePath(deps.mediaDir, requestId);
      let sizeBytes: number;
      try {
        const downloaded = await downloadTelegramFile(handle.api, document.file_id, filePath, {
          maxBytes: ARCHIVE_MAX_BYTES,
          ...(document.file_size === undefined ? {} : { knownSizeBytes: document.file_size }),
        });
        sizeBytes = downloaded.sizeBytes;
      } catch (error) {
        await deleteQuietly(filePath);
        if (tooBigMediaError(error)) return err(tooBigError());
        if (error instanceof MediaError) return err(genericError());
        throw error;
      }

      const locale = await deps.directory.getUserLocale(tenant.actorTelegramId);
      let statusMessageId: number;
      try {
        const status = await handle.api.sendMessage(
          tenant.actorTelegramId,
          deps.i18n.t(locale, "integrations-archive-scanning"),
        );
        statusMessageId = status.message_id;
      } catch (error) {
        await deleteQuietly(filePath);
        log.warn(
          {
            ...tenantLogContext(tenant),
            requestId,
            telegram: describeTelegramError(error),
          },
          "archive status message failed",
        );
        return err(genericError());
      }

      const scan: ArchiveScanJobData = {
        requestId,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        statusChatId: tenant.actorTelegramId,
        statusMessageId,
      };
      await scheduleJob(
        deps.integrationsQueue,
        ARCHIVE_CLEANUP_JOB,
        { requestId },
        {
          jobId: jobIdFor(ARCHIVE_CLEANUP_JOB, requestId),
          delayMs: DAY_MS,
          attempts: 1,
        },
      );
      await scheduleJob(deps.integrationsQueue, ARCHIVE_SCAN_JOB, scan, {
        jobId: jobIdFor(ARCHIVE_SCAN_JOB, requestId),
        delayMs: 0,
        attempts: 3,
        backoff: { type: "exponential", delay: 2_000 },
      });
      log.info({ ...tenantLogContext(tenant), requestId, sizeBytes }, "archive received");
      return ok({ requestId });
    },

    async chooseSender(tenant, requestId, senderIndex) {
      const state = await getOpenScan(tenant);
      if (!state || state.requestId !== requestId) return err(expiredError());
      if (!Number.isInteger(senderIndex) || senderIndex < 0 || !state.senders[senderIndex]) {
        return err(expiredError());
      }
      const status = parseArchiveStatusState(await deps.redis.get(archiveStatusKey(requestId)));
      if (
        !status ||
        status.tenantId !== tenant.tenantId ||
        status.botId !== tenant.botId ||
        status.actorTelegramId !== tenant.actorTelegramId
      ) {
        return err(expiredError());
      }

      const payload: ArchiveImportJobData = {
        requestId,
        senderIndex,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        statusChatId: status.statusChatId,
        statusMessageId: status.statusMessageId,
      };
      await scheduleJob(deps.integrationsQueue, ARCHIVE_IMPORT_JOB, payload, {
        jobId: jobIdFor(ARCHIVE_IMPORT_JOB, requestId),
        delayMs: 0,
        attempts: 3,
        backoff: { type: "exponential", delay: 2_000 },
      });
      log.debug(
        { ...tenantLogContext(tenant), requestId, senderIndex },
        "archive import scheduled",
      );
      return ok(undefined);
    },
  };
}
