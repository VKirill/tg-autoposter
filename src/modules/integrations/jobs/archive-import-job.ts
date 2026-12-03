import { readFile, unlink } from "node:fs/promises";

import type { Job } from "bullmq";
import { GrammyError } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";
import type { Redis } from "ioredis";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import type { ImportedNoteInput, PostContentJson, PostsApi } from "../../posts/index.js";
import {
  exportMessageToContent,
  listSenders,
  noteTitle,
  parseExport,
  type ArchiveImportReport,
  type TelegramExport,
} from "../models/telegram-export.js";
import {
  ARCHIVE_CLEANUP_JOB,
  ARCHIVE_IMPORT_JOB,
  ARCHIVE_SCAN_JOB,
  ARCHIVE_STATE_TTL_SECONDS,
  archiveFilePath,
  archiveScanKey,
  archiveStatusKey,
  parseArchiveScanState,
  parseArchiveStatusState,
  type ArchiveCleanupJobData,
  type ArchiveImportJobData,
  type ArchiveScanJobData,
  type ArchiveScanState,
  type ArchiveStatusState,
} from "../services/archive-import-service.js";

export interface ArchiveJobDeps {
  readonly redis: Redis;
  readonly posts: Pick<
    PostsApi,
    "createImportedNotes" | "validateContent" | "findImportedOriginalIds"
  >;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly mediaDir: string;
}

type LoadedExport =
  | { readonly kind: "ok"; readonly value: TelegramExport }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" };

const EMPTY_KEYBOARD: InlineKeyboardMarkup = { inline_keyboard: [] };
const BATCH_SIZE = 100;
const PROGRESS_STEP = 500;

function tenantOf(data: ArchiveScanJobData): TenantContext {
  return {
    tenantId: data.tenantId,
    botId: data.botId,
    actorTelegramId: data.actorTelegramId,
    role: "owner",
  };
}

function isMissingFile(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

async function loadExport(mediaDir: string, requestId: string): Promise<LoadedExport> {
  let raw: string;
  try {
    raw = await readFile(archiveFilePath(mediaDir, requestId), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { kind: "missing" };
    throw error;
  }
  try {
    const parsed = parseExport(JSON.parse(raw));
    return parsed ? { kind: "ok", value: parsed } : { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  }
}

async function deleteExportFile(mediaDir: string, requestId: string): Promise<void> {
  try {
    await unlink(archiveFilePath(mediaDir, requestId));
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
}

function senderKeyboard(state: ArchiveScanState): InlineKeyboardMarkup {
  return {
    inline_keyboard: state.senders.map((sender, index) => [
      {
        text: `${sender.name} — ${sender.count}`,
        callback_data: `im|0|s.${index}`,
      },
    ]),
  };
}

function statusStateOf(data: ArchiveScanJobData): ArchiveStatusState {
  return {
    requestId: data.requestId,
    tenantId: data.tenantId,
    botId: data.botId,
    actorTelegramId: data.actorTelegramId,
    statusChatId: data.statusChatId,
    statusMessageId: data.statusMessageId,
  };
}

async function editStatus(
  deps: ArchiveJobDeps,
  data: ArchiveScanJobData,
  text: string,
  markup?: InlineKeyboardMarkup,
): Promise<boolean> {
  const handle = await deps.getBotApi(data.botId);
  if (!handle) return false;
  try {
    await handle.api.editMessageText(data.statusChatId, data.statusMessageId, text, {
      ...(markup ? { reply_markup: markup } : {}),
    });
    return true;
  } catch (error) {
    if (error instanceof GrammyError && /message is not modified/i.test(error.description)) {
      return true;
    }
    deps.logger.child({ job: "archive" }).warn(
      {
        telegram: describeTelegramError(error),
        tenantId: data.tenantId,
        botId: data.botId,
        requestId: data.requestId,
      },
      "archive status edit failed",
    );
    return false;
  }
}

async function loadScanState(
  deps: ArchiveJobDeps,
  data: ArchiveImportJobData,
): Promise<ArchiveScanState | null> {
  const scan = parseArchiveScanState(
    await deps.redis.get(archiveScanKey(data.tenantId, data.actorTelegramId)),
  );
  return scan?.requestId === data.requestId ? scan : null;
}

async function removeRequestState(deps: ArchiveJobDeps, data: ArchiveImportJobData): Promise<void> {
  const key = archiveScanKey(data.tenantId, data.actorTelegramId);
  const current = parseArchiveScanState(await deps.redis.get(key));
  if (current?.requestId === data.requestId) await deps.redis.del(key);
  await deps.redis.del(archiveStatusKey(data.requestId));
}

/** `integrations/archive-scan`: parses the uploaded export and offers sender choices. */
export function archiveScanJob(deps: ArchiveJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: ARCHIVE_SCAN_JOB });

  async function process(job: Job<ArchiveScanJobData>): Promise<Record<string, unknown>> {
    const data = job.data;
    const log = childLogger(baseLog, {
      tenantId: data.tenantId,
      botId: data.botId,
      requestId: data.requestId,
    });
    const locale = await deps.directory.getUserLocale(data.actorTelegramId);

    try {
      const loaded = await loadExport(deps.mediaDir, data.requestId);
      if (loaded.kind === "missing") {
        log.warn("archive file missing");
        await editStatus(
          deps,
          data,
          deps.i18n.t(locale, "integrations-archive-expired"),
          EMPTY_KEYBOARD,
        );
        return { completed: "file_missing" };
      }
      if (loaded.kind === "invalid") {
        log.warn("archive invalid");
        await editStatus(
          deps,
          data,
          deps.i18n.t(locale, "integrations-archive-invalid"),
          EMPTY_KEYBOARD,
        );
        await deleteExportFile(deps.mediaDir, data.requestId);
        return { completed: "invalid" };
      }

      const senders = listSenders(loaded.value.messages);
      if (senders.length === 0) {
        await editStatus(
          deps,
          data,
          deps.i18n.t(locale, "integrations-archive-empty"),
          EMPTY_KEYBOARD,
        );
        await deleteExportFile(deps.mediaDir, data.requestId);
        return { completed: "empty" };
      }
      const scan: ArchiveScanState = {
        requestId: data.requestId,
        chatId: loaded.value.chatId,
        senders,
      };
      await deps.redis.set(
        archiveScanKey(data.tenantId, data.actorTelegramId),
        JSON.stringify(scan),
        "EX",
        ARCHIVE_STATE_TTL_SECONDS,
      );
      await deps.redis.set(
        archiveStatusKey(data.requestId),
        JSON.stringify(statusStateOf(data)),
        "EX",
        ARCHIVE_STATE_TTL_SECONDS,
      );
      const choicesShown = await editStatus(
        deps,
        data,
        deps.i18n.t(locale, "integrations-archive-choose-sender"),
        senderKeyboard(scan),
      );
      if (!choicesShown) throw new Error("archive sender choices unavailable");
      log.info(
        { messages: loaded.value.messages.length, senders: senders.length },
        "archive scanned",
      );
      return { completed: true, messages: loaded.value.messages.length, senders: senders.length };
    } catch (error) {
      log.error({ err: error }, "archive import failed");
      throw error;
    }
  }

  return {
    queue: "integrations",
    name: ARCHIVE_SCAN_JOB,
    handle: (job) => process(job as Job<ArchiveScanJobData>),
  };
}

/** `integrations/archive-import`: turns messages of the chosen sender into imported notes. */
export function archiveImportJob(deps: ArchiveJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: ARCHIVE_IMPORT_JOB });

  async function flushBatch(
    tenant: TenantContext,
    batch: ImportedNoteInput[],
    batchIndex: number,
    log: Logger,
  ): Promise<number[]> {
    if (batch.length === 0) return [];
    const numbers = await deps.posts.createImportedNotes(tenant, batch);
    log.debug({ batch: batchIndex, size: batch.length }, "archive batch stored");
    return numbers;
  }

  async function process(job: Job<ArchiveImportJobData>): Promise<Record<string, unknown>> {
    const data = job.data;
    const started = Date.now();
    const log = childLogger(baseLog, {
      tenantId: data.tenantId,
      botId: data.botId,
      requestId: data.requestId,
    });
    const locale: Locale = await deps.directory.getUserLocale(data.actorTelegramId);

    try {
      const scan = await loadScanState(deps, data);
      const sender = scan?.senders[data.senderIndex];
      if (!scan || !sender) {
        await editStatus(
          deps,
          data,
          deps.i18n.t(locale, "integrations-archive-expired"),
          EMPTY_KEYBOARD,
        );
        return { completed: "expired" };
      }

      const loaded = await loadExport(deps.mediaDir, data.requestId);
      if (loaded.kind === "missing") {
        log.warn("archive file missing");
        await editStatus(
          deps,
          data,
          deps.i18n.t(locale, "integrations-archive-expired"),
          EMPTY_KEYBOARD,
        );
        return { completed: "file_missing" };
      }
      if (loaded.kind === "invalid") {
        log.warn("archive invalid");
        await editStatus(
          deps,
          data,
          deps.i18n.t(locale, "integrations-archive-invalid"),
          EMPTY_KEYBOARD,
        );
        await deleteExportFile(deps.mediaDir, data.requestId);
        return { completed: "invalid" };
      }

      const tenant = tenantOf(data);
      const senderMessages = loaded.value.messages.filter(
        (message) => message.from_id === sender.fromId,
      );
      const existing = await deps.posts.findImportedOriginalIds(
        data.tenantId,
        "telegram-archive",
        scan.chatId,
      );
      const mediaPrefix = deps.i18n.t(locale, "integrations-archive-no-media-prefix");
      let batch: ImportedNoteInput[] = [];
      let batchIndex = 0;
      let imported = 0;
      let duplicates = 0;
      let serviceSkipped = 0;
      let emptySkipped = 0;
      let missingMedia = 0;
      let withIssues = 0;
      let firstNote: number | undefined;
      let lastNote: number | undefined;
      let done = 0;

      for (const message of senderMessages) {
        done += 1;
        if (message.type === "service") {
          serviceSkipped += 1;
        } else if (existing.has(message.id)) {
          duplicates += 1;
        } else {
          const converted = exportMessageToContent(message);
          if (!converted) {
            emptySkipped += 1;
          } else {
            const content: PostContentJson = {
              version: 1,
              text: converted.text,
              entities: [...converted.entities],
              media: [],
              linkPreview: null,
              buttons: [],
              showCaptionAboveMedia: false,
              meta: {
                importSource: "telegram-archive",
                originalChatId: scan.chatId,
                originalMessageId: message.id,
                originalDate: message.date,
                missingMedia: converted.missingMedia,
              },
            };
            if (deps.posts.validateContent(content).length > 0) withIssues += 1;
            if (converted.missingMedia) missingMedia += 1;
            batch.push({
              title: noteTitle(converted.text, converted.missingMedia, mediaPrefix),
              content,
              source: "import",
            });
          }
        }

        if (batch.length === BATCH_SIZE) {
          const numbers = await flushBatch(tenant, batch, batchIndex, log);
          batchIndex += 1;
          batch = [];
          imported += numbers.length;
          if (numbers[0] !== undefined && firstNote === undefined) firstNote = numbers[0];
          if (numbers.at(-1) !== undefined) lastNote = numbers.at(-1);
        }
        if (done % PROGRESS_STEP === 0) {
          await editStatus(
            deps,
            data,
            deps.i18n.t(locale, "integrations-archive-progress", {
              done,
              total: senderMessages.length,
            }),
            EMPTY_KEYBOARD,
          );
        }
      }

      const numbers = await flushBatch(tenant, batch, batchIndex, log);
      imported += numbers.length;
      if (numbers[0] !== undefined && firstNote === undefined) firstNote = numbers[0];
      if (numbers.at(-1) !== undefined) lastNote = numbers.at(-1);

      const report: ArchiveImportReport = {
        imported,
        duplicates,
        serviceSkipped,
        emptySkipped,
        missingMedia,
        withIssues,
        ...(firstNote === undefined ? {} : { firstNote }),
        ...(lastNote === undefined ? {} : { lastNote }),
      };
      await editStatus(
        deps,
        data,
        deps.i18n.t(locale, "integrations-archive-done", {
          imported,
          first: firstNote ?? 0,
          last: lastNote ?? 0,
          duplicates,
          empty: emptySkipped,
          service: serviceSkipped,
          missingMedia,
          issues: withIssues,
        }),
        EMPTY_KEYBOARD,
      );
      await deleteExportFile(deps.mediaDir, data.requestId);
      await removeRequestState(deps, data);
      const durationMs = Date.now() - started;
      log.info({ ...report, durationMs }, "archive imported");
      return { completed: true, ...report, durationMs };
    } catch (error) {
      log.error({ err: error }, "archive import failed");
      throw error;
    }
  }

  return {
    queue: "integrations",
    name: ARCHIVE_IMPORT_JOB,
    handle: (job) => process(job as Job<ArchiveImportJobData>),
  };
}

/** `integrations/archive-cleanup`: best-effort removal of an archive left for 24 hours. */
export function archiveCleanupJob(deps: ArchiveJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: ARCHIVE_CLEANUP_JOB });

  async function process(job: Job<ArchiveCleanupJobData>): Promise<Record<string, unknown>> {
    const { requestId } = job.data;
    const log = childLogger(baseLog, { requestId });
    try {
      await deleteExportFile(deps.mediaDir, requestId);
      const status = parseArchiveStatusState(await deps.redis.get(archiveStatusKey(requestId)));
      if (status) {
        const key = archiveScanKey(status.tenantId, status.actorTelegramId);
        const scan = parseArchiveScanState(await deps.redis.get(key));
        if (scan?.requestId === requestId) await deps.redis.del(key);
      }
      await deps.redis.del(archiveStatusKey(requestId));
      return { completed: true };
    } catch (error) {
      log.error({ err: error }, "archive import failed");
      throw error;
    }
  }

  return {
    queue: "integrations",
    name: ARCHIVE_CLEANUP_JOB,
    handle: (job) => process(job as Job<ArchiveCleanupJobData>),
  };
}
