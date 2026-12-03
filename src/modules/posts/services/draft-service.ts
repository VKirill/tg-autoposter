import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  err,
  ok,
  tenantLogContext,
  type DomainError,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, ChannelView, TenantDirectory } from "../../channels/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import { hasBlockingIssues, validate, type ContentIssue } from "../models/post-content.js";
import type { PostStatus } from "../models/post-status.js";
import { noteRepository } from "../repositories/note-repository.js";
import { postEventRepository } from "../repositories/post-event-repository.js";
import { postRepository } from "../repositories/post-repository.js";
import type { NoteRow, PostRow } from "../schema.js";
import type { EditService } from "./edit-service.js";
import { mergeDefaults } from "../models/post-options.js";
import { identityRenderHooks, type RenderHooksRef } from "./render-hooks.js";
import { postErrors } from "./post-errors.js";

export interface DraftServiceDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly directory: TenantDirectory;
  readonly logger: Logger;
  /** Edits a published post in Telegram (edit service, Task 23). */
  readonly editPublished?: EditService["editPublished"];
  /** Channel defaults for a draft that gets its only channel (Task 31). */
  readonly hooks?: RenderHooksRef;
}

export interface ImportedNoteInput {
  readonly title: string;
  readonly content: PostContentJson;
  readonly source: "import" | "notion";
}

export interface CreatedDraft {
  readonly note: NoteRow;
  readonly post: PostRow | null;
  readonly issues: ContentIssue[];
}

/** A post with its note and channel, as shown in previews and cards. */
export interface LoadedPost {
  readonly post: PostRow;
  readonly note: NoteRow | null;
  readonly channel: ChannelView | null;
}

const DELETABLE: readonly PostStatus[] = ["draft", "cancelled", "failed"];
const SAVE_WITH_ISSUES: readonly PostStatus[] = ["draft", "failed", "cancelled", "unknown"];

export interface DraftService {
  createDraft(
    tenant: TenantContext,
    content: PostContentJson,
    options: { noteOnly: boolean },
  ): Promise<CreatedDraft>;
  /** Creates notes in the import library without creating posts. */
  createImportedNotes(
    tenant: TenantContext,
    notes: readonly ImportedNoteInput[],
  ): Promise<number[]>;
  /** Creates a draft in a chosen channel from machine-generated content. */
  createDraftFromContent(
    tenant: TenantContext,
    channelId: string,
    content: PostContentJson,
    options: { source: "ai" },
  ): Promise<{ postId: string; postNumber: number }>;
  replaceContent(
    tenant: TenantContext,
    postId: string,
    content: PostContentJson,
  ): Promise<Result<LoadedPost & { issues: ContentIssue[] }, DomainError>>;
  deleteDraft(tenant: TenantContext, postId: string): Promise<Result<void, DomainError>>;
  loadPost(tenant: TenantContext, postId: string): Promise<LoadedPost | null>;
  loadPostByNumber(tenant: TenantContext, number: number): Promise<LoadedPost | null>;
  /** Owner/admin, the post's editor, or a member with `edit_any` on its channel. */
  canEdit(tenant: TenantContext, post: PostRow): Promise<boolean>;
}

/** Notes and draft posts created from private messages. */
export function createDraftService(deps: DraftServiceDeps): DraftService {
  const { db, channels } = deps;
  const log = deps.logger.child({ component: "draft-service" });
  const hooks = () => deps.hooks?.current ?? identityRenderHooks;

  async function channelOf(tenant: TenantContext, channelId: string | null) {
    return channelId ? channels.getChannel(tenant, channelId) : null;
  }

  async function load(tenant: TenantContext, post: PostRow | null): Promise<LoadedPost | null> {
    if (!post) return null;
    const note = post.noteId
      ? await noteRepository.findNoteById(db, tenant.tenantId, post.noteId)
      : null;
    return { post, note, channel: await channelOf(tenant, post.channelId) };
  }

  const service: DraftService = {
    async createDraft(tenant, content, { noteOnly }) {
      const issues = validate(content);
      // Read outside the transaction: the channels module uses its own connection.
      const targets = noteOnly ? [] : await channels.listChannelsWithPermission(tenant, "create");
      const target = targets.length === 1 ? (targets[0] ?? null) : null;
      const options = target
        ? mergeDefaults(
            {},
            await hooks().defaultOptions({
              tenantId: tenant.tenantId,
              channelId: target.id,
              profile: "regular",
            }),
          )
        : {};
      const result = await db.transaction(async (tx) => {
        const noteNo = await deps.directory.nextTenantNumber(tx, tenant.tenantId, "note");
        const note = await noteRepository.insertNote(tx, {
          tenantId: tenant.tenantId,
          number: noteNo,
          kind: "draft",
          title: null,
          content,
          source: "telegram",
          createdBy: tenant.actorTelegramId,
        });
        if (noteOnly) return { note, post: null };
        const postNo = await deps.directory.nextTenantNumber(tx, tenant.tenantId, "post");
        const post = await postRepository.insertPost(tx, {
          tenantId: tenant.tenantId,
          number: postNo,
          noteId: note.id,
          channelId: target?.id ?? null,
          status: "draft",
          options,
          editorTelegramUserId: tenant.actorTelegramId,
        });
        await postEventRepository.insertEvent(tx, {
          postId: post.id,
          tenantId: tenant.tenantId,
          type: "created",
          actor: tenant.actorTelegramId,
          details: { noteId: note.id },
        });
        return { note, post };
      });
      const issueCodes = issues.map((issue) => issue.code);
      if (result.post) {
        log.info(
          {
            ...tenantLogContext(tenant),
            postId: result.post.id,
            noteId: result.note.id,
            mediaCount: content.media.length,
            issueCodes,
          },
          "draft created",
        );
      } else {
        log.info({ ...tenantLogContext(tenant), noteId: result.note.id }, "note created");
      }
      return { ...result, issues };
    },

    async createImportedNotes(tenant, notesToCreate) {
      if (notesToCreate.length === 0) return [];
      const numbers = await db.transaction(async (tx) => {
        const created: number[] = [];
        for (const input of notesToCreate) {
          const number = await deps.directory.nextTenantNumber(tx, tenant.tenantId, "note");
          const title = input.title.trim();
          await noteRepository.insertNote(tx, {
            tenantId: tenant.tenantId,
            number,
            kind: "imported",
            title: title === "" ? null : title.slice(0, 100),
            content: input.content,
            source: input.source,
            createdBy: tenant.actorTelegramId,
          });
          created.push(number);
        }
        return created;
      });
      log.info(
        { ...tenantLogContext(tenant), count: numbers.length, source: notesToCreate[0]?.source },
        "imported notes created",
      );
      return numbers;
    },

    async createDraftFromContent(tenant, channelId, content, { source }) {
      const permission = await channels.requirePermission(tenant, channelId, "create");
      if (!permission.ok) throw permission.error;
      const channel = await channels.getChannel(tenant, channelId);
      if (!channel) throw postErrors.notFound();
      const issues = validate(content);
      if (hasBlockingIssues(issues)) throw postErrors.contentInvalid();
      const options = mergeDefaults(
        {},
        await hooks().defaultOptions({
          tenantId: tenant.tenantId,
          channelId,
          profile: "regular",
        }),
      );
      const created = await db.transaction(async (tx) => {
        const noteNo = await deps.directory.nextTenantNumber(tx, tenant.tenantId, "note");
        const note = await noteRepository.insertNote(tx, {
          tenantId: tenant.tenantId,
          number: noteNo,
          kind: "draft",
          title: null,
          content,
          source,
          createdBy: tenant.actorTelegramId,
        });
        const postNo = await deps.directory.nextTenantNumber(tx, tenant.tenantId, "post");
        const post = await postRepository.insertPost(tx, {
          tenantId: tenant.tenantId,
          number: postNo,
          noteId: note.id,
          channelId,
          status: "draft",
          options,
          editorTelegramUserId: tenant.actorTelegramId,
        });
        await postEventRepository.insertEvent(tx, {
          postId: post.id,
          tenantId: tenant.tenantId,
          type: "created",
          actor: tenant.actorTelegramId,
          details: { noteId: note.id },
        });
        return { postId: post.id, postNumber: post.number };
      });
      log.info(
        { ...tenantLogContext(tenant), postId: created.postId, channelId },
        "ai draft created",
      );
      return created;
    },

    async replaceContent(tenant, postId, content) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (post.status === "published" && deps.editPublished) {
        const edited = await deps.editPublished(tenant, postId, content);
        if (!edited.ok) return edited;
        const loaded = await load(tenant, edited.value);
        return loaded ? ok({ ...loaded, issues: validate(content) }) : err(postErrors.notFound());
      }
      if (!(await service.canEdit(tenant, post))) return err(postErrors.forbidden());
      const issues = validate(content);
      if (post.status === "scheduled") {
        if (hasBlockingIssues(issues)) {
          log.info(
            { ...tenantLogContext(tenant), postId, issueCodes: issues.map((i) => i.code) },
            "content rejected for scheduled post",
          );
          return err(postErrors.contentInvalid());
        }
      } else if (!SAVE_WITH_ISSUES.includes(post.status)) {
        return err(postErrors.wrongStatus({ status: post.status }));
      }
      if (!post.noteId) return err(postErrors.notFound());
      const noteId = post.noteId;
      await db.transaction(async (tx) => {
        await noteRepository.updateNoteContent(tx, tenant.tenantId, noteId, content);
        await postEventRepository.insertEvent(tx, {
          postId,
          tenantId: tenant.tenantId,
          type: "content_edited",
          actor: tenant.actorTelegramId,
        });
      });
      log.info(
        { ...tenantLogContext(tenant), postId, mediaCount: content.media.length },
        "post content replaced",
      );
      const loaded = await load(tenant, post);
      if (!loaded) return err(postErrors.notFound());
      return ok({ ...loaded, issues });
    },

    async deleteDraft(tenant, postId) {
      const post = await postRepository.findPostById(db, tenant.tenantId, postId);
      if (!post) return err(postErrors.notFound());
      if (!DELETABLE.includes(post.status)) {
        return err(postErrors.wrongStatus({ status: post.status }));
      }
      if (!(await service.canEdit(tenant, post))) return err(postErrors.forbidden());
      await db.transaction(async (tx) => {
        await postRepository.deletePost(tx, tenant.tenantId, postId);
        if (!post.noteId) return;
        const note = await noteRepository.findNoteById(tx, tenant.tenantId, post.noteId);
        if (note?.kind !== "draft") return;
        const others = await noteRepository.countPostsUsingNote(tx, tenant.tenantId, note.id, [
          "draft",
          "scheduled",
          "publishing",
          "published",
          "failed",
          "cancelled",
          "deleted",
          "unknown",
        ]);
        if (others === 0) await noteRepository.deleteNote(tx, tenant.tenantId, note.id);
      });
      log.info({ ...tenantLogContext(tenant), postId }, "draft deleted");
      return ok(undefined);
    },

    async loadPost(tenant, postId) {
      return load(tenant, await postRepository.findPostById(db, tenant.tenantId, postId));
    },

    async loadPostByNumber(tenant, number) {
      return load(tenant, await postRepository.findPostByNumber(db, tenant.tenantId, number));
    },

    async canEdit(tenant, post) {
      if (tenant.role === "owner" || tenant.role === "admin") return true;
      if (post.editorTelegramUserId === tenant.actorTelegramId) return true;
      if (!post.channelId) return false;
      const result = await channels.requirePermission(tenant, post.channelId, "edit_any");
      return result.ok;
    },
  };
  return service;
}
