import type { Job } from "bullmq";
import { InputFile } from "grammy";

import type { SecretBox } from "../../../infrastructure/crypto/index.js";
import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import { NotionError, type NotionBlockLite } from "../../../infrastructure/notion/index.js";
import type { BotRateLimiter, JobRegistration } from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import type { MediaItem, PostContentJson, PostsApi } from "../../posts/index.js";
import { notionBlocksToContent } from "../models/notion-blocks.js";
import { integrationSecretRepository } from "../repositories/integration-secret-repository.js";
import {
  NOTION_IMPORT_JOB,
  type NotionImportJobData,
  type NotionReaderFactory,
} from "../services/notion-import-service.js";

export interface NotionImportJobDeps {
  readonly db: Database;
  readonly secretBox: SecretBox;
  readonly notionReaderFactory: NotionReaderFactory;
  readonly posts: Pick<PostsApi, "createImportedNotes" | "validateContent">;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
}

const MAX_BLOCKS = 500;
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 20_000;

type MutableBlock = Omit<NotionBlockLite, "children"> & { children: MutableBlock[] };

interface CollectedPage {
  readonly blocks: readonly NotionBlockLite[];
  readonly pages: number;
  readonly count: number;
  readonly truncated: boolean;
}

function tenantOf(data: NotionImportJobData): TenantContext {
  return {
    tenantId: data.tenantId,
    botId: data.botId,
    actorTelegramId: data.actorTelegramId,
    role: "owner",
  };
}

function isListItem(type: string): boolean {
  return type === "bulleted_list_item" || type === "numbered_list_item";
}

/** Breadth-first child walk: all pages of one parent finish before its queued children. */
async function collectBlocks(
  reader: ReturnType<NotionReaderFactory>,
  pageId: string,
): Promise<CollectedPage> {
  const root: MutableBlock[] = [];
  const queue: { id: string; depth: number; output: MutableBlock[] }[] = [
    { id: pageId, depth: 0, output: root },
  ];
  let pages = 0;
  let count = 0;
  let truncated = false;

  while (queue.length > 0 && count < MAX_BLOCKS && !truncated) {
    const parent = queue.shift();
    if (!parent) break;
    let cursor: string | undefined;
    for (;;) {
      const page = await reader.listChildren(parent.id, cursor);
      pages += 1;
      for (const [index, block] of page.results.entries()) {
        if (count >= MAX_BLOCKS) {
          truncated = true;
          break;
        }
        const copy: MutableBlock = { ...block, children: [] };
        parent.output.push(copy);
        count += 1;
        if (isListItem(block.type) && block.hasChildren && parent.depth < 2) {
          queue.push({ id: block.id, depth: parent.depth + 1, output: copy.children });
        }
        if (
          count === MAX_BLOCKS &&
          (index < page.results.length - 1 || page.nextCursor !== null || queue.length > 0)
        ) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
  }
  if (count >= MAX_BLOCKS && queue.length > 0) truncated = true;
  return { blocks: root, pages, count, truncated };
}

type ImageDownload =
  | { readonly ok: true; readonly buffer: Buffer }
  | { readonly ok: false; readonly reason: "too_big" | "not_image" | "download_failed" };

async function downloadImage(url: string): Promise<ImageDownload> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!response.ok) return { ok: false, reason: "download_failed" };
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!contentType?.startsWith("image/")) return { ok: false, reason: "not_image" };
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_IMAGE_BYTES) return { ok: false, reason: "too_big" };
    if (!response.body) return { ok: false, reason: "download_failed" };

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_big" };
      }
      chunks.push(Buffer.from(value));
    }
    return { ok: true, buffer: Buffer.concat(chunks) };
  } catch {
    return { ok: false, reason: "download_failed" };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function issueText(
  i18n: I18n,
  locale: Locale,
  issues: ReturnType<PostsApi["validateContent"]>,
): string {
  return issues
    .map((issue) => i18n.t(locale, `posts-issue-${issue.code}`, issue.params))
    .join("; ");
}

/** `integrations/notion-import`: reads one page, re-hosts its images and creates an imported note. */
export function notionImportJob(deps: NotionImportJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: NOTION_IMPORT_JOB });

  async function editStatus(data: NotionImportJobData, text: string): Promise<void> {
    const handle = await deps.getBotApi(data.botId);
    if (!handle) return;
    try {
      await handle.api.editMessageText(data.statusChatId, data.statusMessageId, text);
    } catch (error) {
      baseLog.warn(
        {
          telegram: describeTelegramError(error),
          tenantId: data.tenantId,
          botId: data.botId,
          requestId: data.requestId,
        },
        "notion status edit failed",
      );
    }
  }

  async function acquireForUpload(data: NotionImportJobData): Promise<void> {
    for (;;) {
      const decision = await deps.rateLimiter.acquire(data.botId, data.actorTelegramId, "private");
      if (decision.ok) return;
      await sleep(decision.waitMs);
    }
  }

  async function uploadImage(data: NotionImportJobData, buffer: Buffer): Promise<MediaItem | null> {
    const handle = await deps.getBotApi(data.botId);
    if (!handle) throw new Error("bot unavailable");
    await acquireForUpload(data);
    const message = await handle.api.sendPhoto(data.actorTelegramId, new InputFile(buffer), {
      disable_notification: true,
    });
    const largest = message.photo?.at(-1);
    try {
      await handle.api.deleteMessage(data.actorTelegramId, message.message_id);
    } catch (error) {
      baseLog.debug(
        {
          telegram: describeTelegramError(error),
          tenantId: data.tenantId,
          botId: data.botId,
          requestId: data.requestId,
        },
        "notion image upload message not deleted",
      );
    }
    if (!largest) return null;
    return {
      type: "photo",
      fileId: largest.file_id,
      fileUniqueId: largest.file_unique_id,
      width: largest.width,
      height: largest.height,
      ...(largest.file_size !== undefined ? { sizeBytes: largest.file_size } : {}),
    };
  }

  async function process(job: Job<NotionImportJobData>): Promise<Record<string, unknown>> {
    const data = job.data;
    const started = Date.now();
    const log = childLogger(baseLog, {
      tenantId: data.tenantId,
      botId: data.botId,
      requestId: data.requestId,
    });
    const locale = await deps.directory.getUserLocale(data.actorTelegramId);

    try {
      const secret = await integrationSecretRepository.get(
        deps.db,
        data.tenantId,
        "notion",
        data.actorTelegramId,
      );
      if (!secret) {
        await editStatus(data, deps.i18n.t(locale, "integrations-notion-token-missing"));
        return { completed: "token_missing" };
      }

      let notionToken: string;
      try {
        notionToken = deps.secretBox.decrypt(secret.encryptedValue);
      } catch (error) {
        log.error({ err: error }, "notion import failed");
        await editStatus(data, deps.i18n.t(locale, "integrations-notion-token-invalid"));
        return { completed: "token_decrypt_failed" };
      }
      const reader = deps.notionReaderFactory(notionToken);
      const title = await reader.getPageTitle(data.pageId);
      const collected = await collectBlocks(reader, data.pageId);
      log.debug({ pages: collected.pages, blocks: collected.count }, "notion page fetched");

      const converted = notionBlocksToContent(collected.blocks);
      const media: MediaItem[] = [];
      let imageSkips = Math.max(0, converted.images.length - MAX_IMAGES);
      for (const image of converted.images.slice(0, MAX_IMAGES)) {
        const downloaded = await downloadImage(image.url);
        if (!downloaded.ok) {
          imageSkips += 1;
          log.warn({ reason: downloaded.reason }, "notion image skipped");
          continue;
        }
        const uploaded = await uploadImage(data, downloaded.buffer);
        if (!uploaded) {
          imageSkips += 1;
          log.warn({ reason: "download_failed" }, "notion image skipped");
          continue;
        }
        media.push(uploaded);
      }

      const content: PostContentJson = {
        version: 1,
        text: converted.text,
        entities: [...converted.entities],
        media,
        linkPreview: null,
        buttons: [],
        showCaptionAboveMedia: false,
        meta: { importSource: "notion", notionPageId: data.pageId },
      };
      const issues = deps.posts.validateContent(content);
      const tenant = tenantOf(data);
      const numbers = await deps.posts.createImportedNotes(tenant, [
        { title: title ?? "", content, source: "notion" },
      ]);
      const number = numbers[0];
      if (number === undefined) throw new Error("imported note number missing");

      const skipped = converted.skipped + imageSkips;
      const lines = [
        deps.i18n.t(locale, "integrations-notion-done", {
          number,
          length: content.text.length,
          images: media.length,
        }),
      ];
      if (skipped > 0) {
        lines.push(deps.i18n.t(locale, "integrations-import-skipped", { skipped }));
      }
      if (issues.length > 0) {
        lines.push(
          deps.i18n.t(locale, "integrations-import-issues", {
            issues: issueText(deps.i18n, locale, issues),
          }),
        );
      }
      await editStatus(data, lines.join("\n"));
      log.info(
        {
          blocks: collected.count,
          images: media.length,
          skipped,
          durationMs: Date.now() - started,
          noteNumber: number,
        },
        "notion import completed",
      );
      return {
        completed: true,
        noteNumber: number,
        blocks: collected.count,
        images: media.length,
        skipped,
        truncated: collected.truncated,
      };
    } catch (error) {
      if (error instanceof NotionError) {
        if (error.code === "notion_unauthorized") {
          await integrationSecretRepository.remove(
            deps.db,
            data.tenantId,
            "notion",
            data.actorTelegramId,
          );
          await editStatus(data, deps.i18n.t(locale, "integrations-notion-token-invalid"));
          return { completed: "token_invalid" };
        }
        if (error.code === "notion_not_found") {
          await editStatus(data, deps.i18n.t(locale, "integrations-notion-not-found"));
          return { completed: "not_found" };
        }
        log.error({ code: error.code, err: error }, "notion import failed");
        throw error;
      }
      log.error({ code: "unexpected", err: error }, "notion import failed");
      throw error;
    }
  }

  return {
    queue: "integrations",
    name: NOTION_IMPORT_JOB,
    handle: (job) => process(job as Job<NotionImportJobData>),
  };
}
