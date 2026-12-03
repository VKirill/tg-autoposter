import { and, eq, inArray, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { mediaJobs, type MediaJobRow } from "../schema.js";
export type { MediaJobRow } from "../schema.js";

export type MediaJobKind = "watermark" | "slideshow";

export interface QueuedMediaJob {
  readonly tenantId: string;
  readonly postId: string;
  readonly kind: MediaJobKind;
  readonly mediaKey: string;
  readonly settingsHash: string | null;
  readonly details?: Record<string, unknown>;
  readonly requestedBy?: number | null;
}

const key = (tenantId: string, postId: string, kind: MediaJobKind) =>
  and(eq(mediaJobs.tenantId, tenantId), eq(mediaJobs.postId, postId), eq(mediaJobs.kind, kind));

async function mark(
  db: DbOrTx,
  tenantId: string,
  postId: string,
  kind: MediaJobKind,
  patch: Partial<typeof mediaJobs.$inferInsert>,
): Promise<MediaJobRow | null> {
  const [row] = await db
    .update(mediaJobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(key(tenantId, postId, kind))
    .returning();
  return row ?? null;
}

export const mediaJobsRepository = {
  async upsertQueued(db: DbOrTx, row: QueuedMediaJob): Promise<MediaJobRow> {
    const values = {
      tenantId: row.tenantId,
      postId: row.postId,
      kind: row.kind,
      mediaKey: row.mediaKey,
      settingsHash: row.settingsHash,
      details: row.details ?? null,
      status: "queued" as const,
      errorCode: null,
      attempts: 0,
      requestedBy: row.requestedBy ?? null,
    };
    const [saved] = await db
      .insert(mediaJobs)
      .values(values)
      .onConflictDoUpdate({
        target: [mediaJobs.postId, mediaJobs.kind],
        set: {
          status: "queued",
          mediaKey: row.mediaKey,
          settingsHash: row.settingsHash,
          details: row.details ?? null,
          errorCode: null,
          attempts: 0,
          requestedBy: row.requestedBy ?? null,
          updatedAt: new Date(),
        },
      })
      .returning();
    if (!saved) throw new Error("media job upsert returned no row");
    return saved;
  },

  async get(
    db: DbOrTx,
    tenantId: string,
    postId: string,
    kind: MediaJobKind,
  ): Promise<MediaJobRow | null> {
    const [row] = await db
      .select()
      .from(mediaJobs)
      .where(key(tenantId, postId, kind));
    return row ?? null;
  },

  async markProcessing(db: DbOrTx, tenantId: string, postId: string, kind: MediaJobKind) {
    const [row] = await db
      .update(mediaJobs)
      .set({
        status: "processing",
        attempts: sql`${mediaJobs.attempts} + 1`,
        updatedAt: new Date(),
      })
      .where(key(tenantId, postId, kind))
      .returning();
    return row ?? null;
  },

  markDone: (
    db: DbOrTx,
    tenantId: string,
    postId: string,
    kind: MediaJobKind,
    details?: Record<string, unknown>,
  ) =>
    mark(db, tenantId, postId, kind, {
      status: "done",
      errorCode: null,
      ...(details ? { details } : {}),
    }),
  markFailed: (db: DbOrTx, tenantId: string, postId: string, kind: MediaJobKind, code: string) =>
    mark(db, tenantId, postId, kind, { status: "failed", errorCode: code }),
  markSkipped: (db: DbOrTx, tenantId: string, postId: string, kind: MediaJobKind) =>
    mark(db, tenantId, postId, kind, { status: "skipped", errorCode: null }),
  markCancelled: (db: DbOrTx, tenantId: string, postId: string, kind: MediaJobKind) =>
    mark(db, tenantId, postId, kind, { status: "cancelled" }),

  async cancelForPost(db: DbOrTx, tenantId: string, postId: string): Promise<void> {
    await db
      .update(mediaJobs)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(
        and(
          eq(mediaJobs.tenantId, tenantId),
          eq(mediaJobs.postId, postId),
          inArray(mediaJobs.status, ["queued", "processing"]),
        ),
      );
  },
};
