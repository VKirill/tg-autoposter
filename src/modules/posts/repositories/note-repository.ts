import { and, count, desc, eq, inArray } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { NoteKind, NoteSource, PostStatus } from "../models/post-status.js";
import { notes, posts, type NoteRow } from "../schema.js";

export interface InsertNoteInput {
  readonly tenantId: string;
  readonly number: number;
  readonly kind: NoteKind;
  readonly title: string | null;
  readonly content: PostContentJson;
  readonly source: NoteSource;
  readonly createdBy: number;
}

/** Notes library queries; every query filters by `tenantId`. */
export const noteRepository = {
  async insertNote(db: DbOrTx, input: InsertNoteInput): Promise<NoteRow> {
    const [row] = await db.insert(notes).values(input).returning();
    if (!row) throw new Error("note insert returned no row");
    return row;
  },

  async findNoteById(db: DbOrTx, tenantId: string, id: string): Promise<NoteRow | null> {
    const [row] = await db
      .select()
      .from(notes)
      .where(and(eq(notes.tenantId, tenantId), eq(notes.id, id)));
    return row ?? null;
  },

  async findNoteByNumber(db: DbOrTx, tenantId: string, number: number): Promise<NoteRow | null> {
    const [row] = await db
      .select()
      .from(notes)
      .where(and(eq(notes.tenantId, tenantId), eq(notes.number, number)));
    return row ?? null;
  },

  async findNotesByIds(db: DbOrTx, tenantId: string, ids: readonly string[]): Promise<NoteRow[]> {
    if (ids.length === 0) return [];
    return db
      .select()
      .from(notes)
      .where(and(eq(notes.tenantId, tenantId), inArray(notes.id, [...ids])));
  },

  /** How many posts (any status) reference each note. */
  async countPostsByNotes(
    db: DbOrTx,
    tenantId: string,
    noteIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (noteIds.length === 0) return new Map();
    const rows = await db
      .select({ noteId: posts.noteId, value: count() })
      .from(posts)
      .where(and(eq(posts.tenantId, tenantId), inArray(posts.noteId, [...noteIds])))
      .groupBy(posts.noteId);
    return new Map(rows.flatMap((row) => (row.noteId ? [[row.noteId, row.value] as const] : [])));
  },

  async updateNoteContent(
    db: DbOrTx,
    tenantId: string,
    id: string,
    content: PostContentJson,
  ): Promise<void> {
    await db
      .update(notes)
      .set({ content, updatedAt: new Date() })
      .where(and(eq(notes.tenantId, tenantId), eq(notes.id, id)));
  },

  async renameNote(db: DbOrTx, tenantId: string, id: string, title: string | null): Promise<void> {
    await db
      .update(notes)
      .set({ title, updatedAt: new Date() })
      .where(and(eq(notes.tenantId, tenantId), eq(notes.id, id)));
  },

  async setNoteKind(db: DbOrTx, tenantId: string, id: string, kind: NoteKind): Promise<void> {
    await db
      .update(notes)
      .set({ kind, updatedAt: new Date() })
      .where(and(eq(notes.tenantId, tenantId), eq(notes.id, id)));
  },

  async listNotes(
    db: DbOrTx,
    tenantId: string,
    options: { kind: NoteKind | "all"; offset: number; limit: number },
  ): Promise<NoteRow[]> {
    const filters = [eq(notes.tenantId, tenantId)];
    if (options.kind !== "all") filters.push(eq(notes.kind, options.kind));
    return db
      .select()
      .from(notes)
      .where(and(...filters))
      .orderBy(desc(notes.updatedAt))
      .offset(options.offset)
      .limit(options.limit);
  },

  async countNotes(db: DbOrTx, tenantId: string, kind: NoteKind | "all"): Promise<number> {
    const filters = [eq(notes.tenantId, tenantId)];
    if (kind !== "all") filters.push(eq(notes.kind, kind));
    const [row] = await db
      .select({ value: count() })
      .from(notes)
      .where(and(...filters));
    return row?.value ?? 0;
  },

  async countPostsUsingNote(
    db: DbOrTx,
    tenantId: string,
    noteId: string,
    statuses: readonly PostStatus[],
  ): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.noteId, noteId),
          inArray(posts.status, [...statuses]),
        ),
      );
    return row?.value ?? 0;
  },

  async deleteNote(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(notes)
      .where(and(eq(notes.tenantId, tenantId), eq(notes.id, id)))
      .returning({ id: notes.id });
    return rows.length > 0;
  },
};
