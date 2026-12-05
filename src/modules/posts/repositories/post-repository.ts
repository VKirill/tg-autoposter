import { and, asc, count, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";

import type { DbOrTx, Transaction } from "../../../infrastructure/db/index.js";
import type { PostOptions } from "../models/post-options.js";
import type { PostKind, PostStatus } from "../models/post-status.js";
import { notes, posts, type PostRow } from "../schema.js";

export interface InsertPostInput {
  readonly tenantId: string;
  readonly number: number;
  readonly noteId: string | null;
  readonly channelId: string | null;
  readonly kind?: PostKind;
  readonly status?: PostStatus;
  readonly publishAt?: Date | null;
  readonly options?: PostOptions;
  readonly editorTelegramUserId: number;
  readonly parentPostId?: string | null;
}

export interface PostPatch {
  noteId: string | null;
  channelId: string | null;
  kind: PostKind;
  status: PostStatus;
  publishAt: Date | null;
  publishedAt: Date | null;
  messageIds: number[];
  options: PostOptions;
  lastErrorCode: string | null;
  lastErrorAt: Date | null;
  editorTelegramUserId: number;
}

const ACTIVE: PostStatus[] = ["scheduled", "publishing"];

/** Post queries. Tenant queries filter by `tenantId`; `findPostByIdForUpdate` is for jobs. */
export const postRepository = {
  async insertPost(db: DbOrTx, input: InsertPostInput): Promise<PostRow> {
    const [row] = await db.insert(posts).values(input).returning();
    if (!row) throw new Error("post insert returned no row");
    return row;
  },

  async findPostById(db: DbOrTx, tenantId: string, id: string): Promise<PostRow | null> {
    const [row] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id)));
    return row ?? null;
  },

  /** A post by id without a tenant filter, for jobs that carry only the id. */
  async findPostByIdForJob(db: DbOrTx, id: string): Promise<PostRow | null> {
    const [row] = await db.select().from(posts).where(eq(posts.id, id));
    return row ?? null;
  },

  /** Locks the row inside a job transaction; no tenant filter (the job knows only the id). */
  async findPostByIdForUpdate(tx: Transaction, id: string): Promise<PostRow | null> {
    const [row] = await tx.select().from(posts).where(eq(posts.id, id)).for("update");
    return row ?? null;
  },

  async findPostByNumber(db: DbOrTx, tenantId: string, number: number): Promise<PostRow | null> {
    const [row] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.number, number)));
    return row ?? null;
  },

  async updatePost(
    db: DbOrTx,
    tenantId: string,
    id: string,
    patch: Partial<PostPatch>,
  ): Promise<PostRow | null> {
    const [row] = await db
      .update(posts)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id)))
      .returning();
    return row ?? null;
  },

  async listScheduledForChannel(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    from: Date,
    to: Date,
    page: { offset: number; limit: number },
  ): Promise<PostRow[]> {
    return db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.channelId, channelId),
          inArray(posts.status, ACTIVE),
          gte(posts.publishAt, from),
          lt(posts.publishAt, to),
        ),
      )
      .orderBy(asc(posts.publishAt), asc(posts.number))
      .offset(page.offset)
      .limit(page.limit);
  },

  async countScheduledForChannel(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    from: Date,
    to: Date,
  ): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.channelId, channelId),
          inArray(posts.status, ACTIVE),
          gte(posts.publishAt, from),
          lt(posts.publishAt, to),
        ),
      );
    return row?.value ?? 0;
  },

  /** Publish times already taken in a channel (scheduled or publishing). */
  async listTakenTimes(db: DbOrTx, channelId: string, from: Date, to: Date): Promise<Date[]> {
    const rows = await db
      .select({ publishAt: posts.publishAt })
      .from(posts)
      .where(
        and(
          eq(posts.channelId, channelId),
          inArray(posts.status, ACTIVE),
          gte(posts.publishAt, from),
          lt(posts.publishAt, to),
        ),
      );
    return rows.flatMap((row) => (row.publishAt ? [row.publishAt] : []));
  },

  /** Tenant-scoped, chronologically ordered publish times in a channel (scheduled or publishing). */
  async listDayPublishTimes(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    from: Date,
    to: Date,
    excludePostId?: string,
  ): Promise<Date[]> {
    const conditions = [
      eq(posts.tenantId, tenantId),
      eq(posts.channelId, channelId),
      inArray(posts.status, ACTIVE),
      gte(posts.publishAt, from),
      lt(posts.publishAt, to),
    ];
    if (excludePostId !== undefined) {
      conditions.push(ne(posts.id, excludePostId));
    }
    const rows = await db
      .select({ publishAt: posts.publishAt })
      .from(posts)
      .where(and(...conditions))
      .orderBy(asc(posts.publishAt), asc(posts.number));
    return rows.flatMap((row) => (row.publishAt ? [row.publishAt] : []));
  },

  /** Plain texts of the newest published posts in one channel, for style examples. */
  async listRecentPublishedTexts(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    limit: number,
  ): Promise<string[]> {
    const rows = await db
      .select({ content: notes.content })
      .from(posts)
      .innerJoin(notes, eq(notes.id, posts.noteId))
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(notes.tenantId, tenantId),
          eq(posts.channelId, channelId),
          eq(posts.status, "published"),
        ),
      )
      .orderBy(desc(posts.publishedAt), desc(posts.number))
      .limit(Math.min(Math.max(Math.trunc(limit), 1), 20));
    return rows.map((row) => row.content.text.trim()).filter((text) => text !== "");
  },

  /** Posts whose `coalesce(published_at, publish_at)` is in `[from, to)`, with note feed data. */
  async listPostsInRange(
    db: DbOrTx,
    tenantId: string,
    query: {
      channelIds?: readonly string[];
      from: Date;
      to: Date;
      statuses: readonly PostStatus[];
    },
  ): Promise<(PostRow & { noteTitle: string | null; noteText: string | null })[]> {
    if (query.statuses.length === 0) return [];
    const at = sql<Date>`coalesce(${posts.publishedAt}, ${posts.publishAt})`;
    const filters = [
      eq(posts.tenantId, tenantId),
      inArray(posts.status, [...query.statuses]),
      sql`${at} >= ${query.from.toISOString()}`,
      sql`${at} < ${query.to.toISOString()}`,
    ];
    if (query.channelIds) {
      if (query.channelIds.length === 0) return [];
      filters.push(inArray(posts.channelId, [...query.channelIds]));
    }
    const rows = await db
      .select({ post: posts, noteTitle: notes.title, noteText: notes.content })
      .from(posts)
      .leftJoin(notes, eq(notes.id, posts.noteId))
      .where(and(...filters))
      .orderBy(asc(at), asc(posts.number));
    return rows.map((row) => ({
      ...row.post,
      noteTitle: row.noteTitle,
      noteText: row.noteText?.text ?? null,
    }));
  },

  /** Locks a post for a lifecycle job; the job knows the tenant from the row. */
  async lockForLifecycle(tx: Transaction, tenantId: string, id: string): Promise<PostRow | null> {
    const [row] = await tx
      .select()
      .from(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id)))
      .for("update");
    return row ?? null;
  },

  async markPinned(db: DbOrTx, tenantId: string, id: string, at: Date): Promise<PostRow | null> {
    return setLifecycle(db, tenantId, id, { pinnedAt: at });
  },

  async markUnpinned(db: DbOrTx, tenantId: string, id: string, at: Date): Promise<PostRow | null> {
    return setLifecycle(db, tenantId, id, { unpinnedAt: at });
  },

  /** `source` only selects the event the caller writes; the row change is the same. */
  async markDeleted(
    db: DbOrTx,
    tenantId: string,
    id: string,
    at: Date,
    _source: "job" | "manual" | "external",
  ): Promise<PostRow | null> {
    return setLifecycle(db, tenantId, id, { deletedAt: at, status: "deleted" });
  },

  async markDeleteReminded(
    db: DbOrTx,
    tenantId: string,
    id: string,
    at: Date,
  ): Promise<PostRow | null> {
    return setLifecycle(db, tenantId, id, { deleteRemindedAt: at });
  },

  async deletePost(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id)))
      .returning({ id: posts.id });
    return rows.length > 0;
  },
};

async function setLifecycle(
  db: DbOrTx,
  tenantId: string,
  id: string,
  patch: Partial<
    Pick<PostRow, "pinnedAt" | "unpinnedAt" | "deletedAt" | "deleteRemindedAt" | "status">
  >,
): Promise<PostRow | null> {
  const [row] = await db
    .update(posts)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id)))
    .returning();
  return row ?? null;
}
