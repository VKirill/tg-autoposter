import { randomUUID } from "node:crypto";

import type { Queue } from "bullmq";

import type { SecretBox } from "../../../infrastructure/crypto/index.js";
import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { NotionError, type NotionReader } from "../../../infrastructure/notion/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DomainError,
  TimeoutError,
  err,
  ok,
  tenantLogContext,
  withTimeout,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import { extractNotionPageId } from "../models/notion-blocks.js";
import { integrationSecretRepository } from "../repositories/integration-secret-repository.js";

export const NOTION_IMPORT_JOB = "notion-import";
const VERIFY_TIMEOUT_MS = 10_000;

export type NotionReaderFactory = (token: string) => NotionReader;

export interface NotionImportJobData {
  readonly requestId: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly pageId: string;
  readonly statusChatId: number;
  readonly statusMessageId: number;
}

export interface NotionImportService {
  hasToken(tenant: TenantContext): Promise<boolean>;
  saveToken(tenant: TenantContext, token: string): Promise<Result<void, DomainError>>;
  removeToken(tenant: TenantContext): Promise<void>;
  requestImport(
    tenant: TenantContext,
    pageInput: string,
  ): Promise<Result<{ requestId: string }, DomainError>>;
}

export interface NotionImportServiceDeps {
  readonly db: Database;
  readonly integrationsQueue: Queue;
  readonly secretBox: SecretBox;
  readonly notionReaderFactory: NotionReaderFactory;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
}

function badLinkError(): DomainError {
  return new DomainError("notion_bad_link", "integrations-notion-bad-link");
}

function invalidTokenError(): DomainError {
  return new DomainError("notion_token_invalid", "integrations-notion-token-invalid");
}

function missingTokenError(): DomainError {
  return new DomainError("notion_token_missing", "integrations-notion-token-missing");
}

function genericError(): DomainError {
  return new DomainError("notion_unavailable", "common-error-generic");
}

/** Notion token storage and import-request enqueueing. Tokens never enter logs or job payloads. */
export function createNotionImportService(deps: NotionImportServiceDeps): NotionImportService {
  const log = deps.logger.child({ component: "notion-import" });

  async function hasStoredToken(tenant: TenantContext): Promise<boolean> {
    const row = await integrationSecretRepository.get(
      deps.db,
      tenant.tenantId,
      "notion",
      tenant.actorTelegramId,
    );
    return row !== null;
  }

  return {
    async hasToken(tenant) {
      return hasStoredToken(tenant);
    },

    async saveToken(tenant, token) {
      const reader = deps.notionReaderFactory(token);
      try {
        await withTimeout(reader.verify(), VERIFY_TIMEOUT_MS, "verify notion token");
      } catch (error) {
        if (error instanceof NotionError && error.code === "notion_unauthorized") {
          return err(invalidTokenError());
        }
        if (error instanceof TimeoutError) return err(genericError());
        if (error instanceof NotionError) return err(genericError());
        throw error;
      }

      await integrationSecretRepository.upsert(deps.db, {
        tenantId: tenant.tenantId,
        telegramUserId: tenant.actorTelegramId,
        kind: "notion",
        encryptedValue: deps.secretBox.encrypt(token),
      });
      log.info(tenantLogContext(tenant), "notion token saved");
      return ok(undefined);
    },

    async removeToken(tenant) {
      await integrationSecretRepository.remove(
        deps.db,
        tenant.tenantId,
        "notion",
        tenant.actorTelegramId,
      );
      log.info(tenantLogContext(tenant), "notion token removed");
    },

    async requestImport(tenant, pageInput) {
      const pageId = extractNotionPageId(pageInput);
      if (!pageId) return err(badLinkError());
      if (!(await hasStoredToken(tenant))) return err(missingTokenError());

      const handle = await deps.getBotApi(tenant.botId);
      if (!handle) return err(genericError());
      const locale = await deps.directory.getUserLocale(tenant.actorTelegramId);
      const status = await handle.api.sendMessage(
        tenant.actorTelegramId,
        deps.i18n.t(locale, "integrations-notion-working"),
      );
      const requestId = randomUUID();
      const payload: NotionImportJobData = {
        requestId,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        pageId,
        statusChatId: tenant.actorTelegramId,
        statusMessageId: status.message_id,
      };
      await scheduleJob(deps.integrationsQueue, NOTION_IMPORT_JOB, payload, {
        jobId: jobIdFor(NOTION_IMPORT_JOB, requestId),
        delayMs: 0,
        attempts: 3,
        backoff: { type: "exponential", delay: 2_000 },
      });
      log.debug({ ...tenantLogContext(tenant), requestId }, "notion import scheduled");
      return ok({ requestId });
    },
  };
}
