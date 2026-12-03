import type { Job } from "bullmq";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import { buildFromAlbum, validate } from "../models/post-content.js";
import type { PostContentJson } from "../models/post-content-json.js";
import {
  ALBUM_FLUSH_JOB,
  type AlbumBuffer,
  type AlbumFlushJobData,
} from "../services/album-buffer.js";
import type { CaptureFlow } from "../services/capture-flow.js";
import type { DraftService } from "../services/draft-service.js";

export interface AlbumFlushDeps {
  readonly buffer: AlbumBuffer;
  readonly flow: CaptureFlow;
  readonly drafts: DraftService;
  readonly getBotApi: BotApiProvider;
  readonly directory: TenantDirectory;
  readonly i18n: I18n;
  readonly logger: Logger;
}

export type AlbumFlushResult =
  | { status: "empty" }
  | { status: "bot_unavailable" }
  | { status: "unsupported" }
  | { status: "appended"; postId: string; items: number }
  | { status: "flushed"; items: number };

const ALBUM_MAX = 10;

function appendMedia(base: PostContentJson, extra: PostContentJson): PostContentJson {
  return {
    ...base,
    text: base.text === "" ? extra.text : base.text,
    entities: base.text === "" ? extra.entities : base.entities,
    media: [...base.media, ...extra.media],
    meta: {
      ...base.meta,
      sourceMessageIds: [
        ...(base.meta?.sourceMessageIds ?? []),
        ...(extra.meta?.sourceMessageIds ?? []),
      ],
      mediaGroupId: base.meta?.mediaGroupId ?? extra.meta?.mediaGroupId ?? null,
    },
  };
}

/** `post-lifecycle/album-flush`: turns the buffered parts of one album into one draft. */
export function createAlbumFlushJob(deps: AlbumFlushDeps): JobRegistration {
  const log = deps.logger.child({ job: ALBUM_FLUSH_JOB });

  async function handle(job: Job<AlbumFlushJobData>): Promise<AlbumFlushResult> {
    const data = job.data;
    const parts = await deps.buffer.drain(data.botId, data.chatId, data.mediaGroupId);
    if (parts.length === 0) return { status: "empty" };

    const tenant: TenantContext = {
      tenantId: data.tenantId,
      botId: data.botId,
      actorTelegramId: data.actorTelegramId,
      role: data.role,
    };
    const context = { tenantId: data.tenantId, botId: data.botId, mediaGroupId: data.mediaGroupId };
    const handleApi = await deps.getBotApi(data.botId);
    if (!handleApi) {
      log.warn(context, "album flush skipped: bot unavailable");
      return { status: "bot_unavailable" };
    }
    const locale = await deps.directory.getUserLocale(data.actorTelegramId);
    const built = buildFromAlbum(parts);
    if (!built.ok) {
      await handleApi.api.sendMessage(data.chatId, deps.i18n.t(locale, "posts-unsupported"));
      log.info(context, "album refused: unsupported parts");
      return { status: "unsupported" };
    }

    const input = { tenant, handle: handleApi, chatId: data.chatId, locale };
    const flushedPostId = await deps.buffer.flushedPostId(
      data.botId,
      data.chatId,
      data.mediaGroupId,
    );
    if (flushedPostId) {
      const loaded = await deps.drafts.loadPost(tenant, flushedPostId);
      const note = loaded?.note;
      if (note && note.content.media.length + built.value.media.length <= ALBUM_MAX) {
        const merged = appendMedia(note.content, built.value);
        const result = await deps.drafts.replaceContent(tenant, flushedPostId, merged);
        if (result.ok) {
          await deps.flow.resendPreview(input, flushedPostId);
          log.info(
            { ...context, postId: flushedPostId, items: merged.media.length },
            "album flushed",
          );
          return { status: "appended", postId: flushedPostId, items: merged.media.length };
        }
      }
    }

    const { outcome, postId } = await deps.flow.ingest({ ...input, content: built.value });
    if (postId) await deps.buffer.markFlushed(data.botId, data.chatId, data.mediaGroupId, postId);
    log.info(
      {
        ...context,
        ...(postId ? { postId } : {}),
        items: built.value.media.length,
        outcome,
        issueCodes: validate(built.value).map((issue) => issue.code),
      },
      "album flushed",
    );
    return { status: "flushed", items: built.value.media.length };
  }

  return {
    queue: "post-lifecycle",
    name: ALBUM_FLUSH_JOB,
    handle: (job) => handle(job as Job<AlbumFlushJobData>),
  };
}
