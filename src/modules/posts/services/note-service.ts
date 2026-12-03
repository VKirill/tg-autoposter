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
import type { ChannelsApi } from "../../channels/index.js";
import type { NoteKind } from "../models/post-status.js";
import { noteRepository } from "../repositories/note-repository.js";
import type { NoteRow } from "../schema.js";
import type { CreatedDraft, DraftService } from "./draft-service.js";
import { postErrors } from "./post-errors.js";

export const NOTE_TITLE_MAX = 100;

export const noteErrors = {
  notFound: () => new DomainError("note_not_found", "common-error-not-found"),
  inUse: () => new DomainError("note_in_use", "notes-in-use"),
} as const;

export interface NoteService {
  /** Owner/admin, or anyone with `create` in some channel. */
  canUseNotes(tenant: TenantContext): Promise<boolean>;
  /** A copy of the note's content as a new draft note and draft post. */
  useAsDraft(tenant: TenantContext, noteNumber: number): Promise<Result<CreatedDraft, DomainError>>;
  rename(
    tenant: TenantContext,
    noteId: string,
    title: string,
  ): Promise<Result<NoteRow, DomainError>>;
  setKind(
    tenant: TenantContext,
    noteNumber: number,
    kind: NoteKind,
  ): Promise<Result<NoteRow, DomainError>>;
  remove(tenant: TenantContext, noteNumber: number): Promise<Result<void, DomainError>>;
}

export interface NoteServiceDeps {
  readonly db: Database;
  readonly channels: ChannelsApi;
  readonly drafts: DraftService;
  readonly logger: Logger;
}

/** The notes library: reuse, rename, kind, delete. */
export function createNoteService(deps: NoteServiceDeps): NoteService {
  const { db, channels } = deps;
  const log = deps.logger.child({ component: "notes" });

  async function mayModify(tenant: TenantContext, note: NoteRow): Promise<boolean> {
    if (tenant.role === "owner" || tenant.role === "admin") return true;
    if (note.createdBy === tenant.actorTelegramId) return true;
    // Editors (`edit_any` somewhere) may change any note; authors only their own.
    return channels.hasAnyPermission(tenant, "edit_any");
  }

  async function modifiable(
    tenant: TenantContext,
    note: NoteRow | null,
  ): Promise<Result<NoteRow, DomainError>> {
    if (!note) return err(noteErrors.notFound());
    return (await mayModify(tenant, note)) ? ok(note) : err(postErrors.forbidden());
  }

  const service: NoteService = {
    async canUseNotes(tenant) {
      return channels.hasAnyPermission(tenant, "create");
    },

    async useAsDraft(tenant, noteNumber) {
      if (!(await service.canUseNotes(tenant))) return err(postErrors.forbidden());
      const note = await noteRepository.findNoteByNumber(db, tenant.tenantId, noteNumber);
      if (!note) return err(noteErrors.notFound());
      const created = await deps.drafts.createDraft(tenant, note.content, { noteOnly: false });
      log.info({ ...tenantLogContext(tenant), noteId: note.id, action: "use" }, "note changed");
      return ok(created);
    },

    async rename(tenant, noteId, title) {
      const note = await modifiable(
        tenant,
        await noteRepository.findNoteById(db, tenant.tenantId, noteId),
      );
      if (!note.ok) return note;
      const trimmed = title.trim();
      const value = trimmed === "" || trimmed === "-" ? null : trimmed.slice(0, NOTE_TITLE_MAX);
      await noteRepository.renameNote(db, tenant.tenantId, noteId, value);
      log.info({ ...tenantLogContext(tenant), noteId, action: "rename" }, "note changed");
      return ok({ ...note.value, title: value });
    },

    async setKind(tenant, noteNumber, kind) {
      const note = await modifiable(
        tenant,
        await noteRepository.findNoteByNumber(db, tenant.tenantId, noteNumber),
      );
      if (!note.ok) return note;
      await noteRepository.setNoteKind(db, tenant.tenantId, note.value.id, kind);
      log.info(
        { ...tenantLogContext(tenant), noteId: note.value.id, action: `kind:${kind}` },
        "note changed",
      );
      return ok({ ...note.value, kind });
    },

    async remove(tenant, noteNumber) {
      const note = await modifiable(
        tenant,
        await noteRepository.findNoteByNumber(db, tenant.tenantId, noteNumber),
      );
      if (!note.ok) return note;
      const active = await noteRepository.countPostsUsingNote(db, tenant.tenantId, note.value.id, [
        "scheduled",
        "publishing",
      ]);
      if (active > 0) return err(noteErrors.inUse());
      await noteRepository.deleteNote(db, tenant.tenantId, note.value.id);
      log.info(
        { ...tenantLogContext(tenant), noteId: note.value.id, action: "delete" },
        "note changed",
      );
      return ok(undefined);
    },
  };
  return service;
}
