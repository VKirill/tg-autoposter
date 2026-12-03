import { GrammyError, HttpError } from "grammy";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  DomainError,
  err,
  ok,
  tenantLogContext,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { BotApiProvider, ChannelsApi } from "../../channels/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import { hasBlockingIssues, sameMedia, toSendPlan, validate } from "../models/post-content.js";
import { classifyTelegramError } from "../models/telegram-error.js";
import { noteRepository } from "../repositories/note-repository.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository } from "../repositories/post-repository.js";
import type { PostRow } from "../schema.js";
import { postErrors } from "./post-errors.js";

export const editErrors = {
  mediaUnsupported: () =>
    new DomainError("post_edit_media_unsupported", "posts-edit-media-unsupported"),
  messageMissing: () => new DomainError("post_message_missing", "posts-message-missing"),
  failed: (reason: string) => new DomainError("post_edit_failed", "posts-edit-failed", { reason }),
} as const;

export interface EditService {
  /** Changes the text or caption of a published post in the channel, then its note. */
  editPublished(
    tenant: TenantContext,
    postId: string,
    content: PostContentJson,
  ): Promise<Result<PostRow, DomainError>>;
}

export interface EditServiceDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly getBotApi: BotApiProvider;
  readonly logger: Logger;
}

const NOT_MODIFIED = /message is not modified/i;
const MESSAGE_MISSING = /message to edit not found/i;

/** The first send step carries the text or caption and the buttons. */
function editPayload(content: PostContentJson) {
  const [step] = toSendPlan(content, {});
  if (!step) throw new Error("empty send plan");
  if (step.method === "sendMessage") {
    const { text, entities, link_preview_options, reply_markup } = step.params;
    return { kind: "text" as const, text, entities, link_preview_options, reply_markup };
  }
  if (step.method === "sendRichMessage") throw new Error("rich messages cannot be edited");
  if (step.method === "sendMediaGroup") {
    const first = step.params.media[0];
    return {
      kind: "caption" as const,
      caption: first?.caption ?? "",
      caption_entities: first?.caption_entities ?? [],
    };
  }
  const { caption, caption_entities, reply_markup } = step.params;
  return {
    kind: "caption" as const,
    caption: caption ?? "",
    caption_entities: caption_entities ?? [],
    ...(reply_markup ? { reply_markup } : {}),
  };
}

export function createEditService(deps: EditServiceDeps): EditService {
  const { db, channels } = deps;
  const log = deps.logger.child({ component: "edit-service" });

  async function mayEdit(tenant: TenantContext, post: PostRow): Promise<boolean> {
    if (tenant.role === "owner" || tenant.role === "admin") return true;
    if (post.editorTelegramUserId === tenant.actorTelegramId) return true;
    if (!post.channelId) return false;
    return (await channels.requirePermission(tenant, post.channelId, "edit_any")).ok;
  }

  return {
    async editPublished(tenant, postId, content) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (post.status !== "published" || !post.channelId) {
        return err(postErrors.wrongStatus({ status: post.status }));
      }
      if (!(await mayEdit(tenant, post))) return err(postErrors.forbidden());
      const rights = await channels.requireRights(tenant, post.channelId, ["edit"]);
      if (!rights.ok) return rights;
      const channel = rights.value;
      if (hasBlockingIssues(validate(content))) return err(postErrors.contentInvalid());
      const messageId = post.messageIds[0];
      if (messageId === undefined) return err(editErrors.messageMissing());
      const note = post.noteId
        ? await noteRepository.findNoteById(db, tenant.tenantId, post.noteId)
        : null;
      if (!note) return err(postErrors.notFound());

      const old = note.content;
      const textOnly = old.media.length === 0 && content.media.length === 0;
      if (!textOnly && !sameMedia(old, content)) return err(editErrors.mediaUnsupported());
      const handle = await deps.getBotApi(channel.botId);
      if (!handle) return err(editErrors.failed("bot_unavailable"));

      const payload = editPayload(content);
      try {
        if (payload.kind === "text") {
          await handle.api.raw.editMessageText({
            chat_id: channel.telegramChatId,
            message_id: messageId,
            text: payload.text,
            entities: payload.entities,
            ...(payload.link_preview_options
              ? { link_preview_options: payload.link_preview_options }
              : {}),
            ...(payload.reply_markup ? { reply_markup: payload.reply_markup } : {}),
          } as Parameters<typeof handle.api.raw.editMessageText>[0]);
        } else {
          await handle.api.raw.editMessageCaption({
            chat_id: channel.telegramChatId,
            message_id: messageId,
            caption: payload.caption,
            caption_entities: payload.caption_entities,
            ...("reply_markup" in payload && payload.reply_markup
              ? { reply_markup: payload.reply_markup }
              : {}),
          } as Parameters<typeof handle.api.raw.editMessageCaption>[0]);
        }
      } catch (error) {
        if (error instanceof GrammyError && NOT_MODIFIED.test(error.description)) {
          log.debug({ postId }, "published post not modified");
        } else if (error instanceof GrammyError && MESSAGE_MISSING.test(error.description)) {
          log.warn(
            { ...tenantLogContext(tenant), postId, code: "post_message_missing" },
            "post edit failed",
          );
          return err(editErrors.messageMissing());
        } else if (error instanceof GrammyError || error instanceof HttpError) {
          const failure = classifyTelegramError(
            error instanceof GrammyError
              ? { kind: "api", errorCode: error.error_code, description: error.description }
              : { kind: "network" },
          );
          log.warn(
            {
              ...tenantLogContext(tenant),
              postId,
              code: failure.code,
              errorCode: error instanceof GrammyError ? error.error_code : null,
            },
            "post edit failed",
          );
          return err(editErrors.failed(failure.code));
        } else {
          throw error;
        }
      }

      await db.transaction(async (tx) => {
        await noteRepository.updateNoteContent(tx, tenant.tenantId, note.id, content);
        await postEventRepository.insertEvent(tx, {
          postId,
          tenantId: tenant.tenantId,
          type: "content_edited",
          actor: tenant.actorTelegramId,
          details: { published: true },
        });
      });
      log.info({ ...tenantLogContext(tenant), postId, published: true }, "post edited");
      return ok(post);
    },
  };
}
