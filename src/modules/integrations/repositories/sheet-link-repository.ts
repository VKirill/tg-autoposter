import { and, asc, eq, isNull, or } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { SheetsErrorCode } from "../../../infrastructure/google/index.js";
import type { FeedDetail } from "../models/schedule-window.js";
import { sheetLinks, type SheetLinkRow } from "../schema.js";

export interface CreateSheetLinkInput {
  readonly tenantId: string;
  readonly number: number;
  readonly botId: string;
  readonly channelId: string | null;
  readonly spreadsheetId: string;
  readonly spreadsheetTitle: string;
  readonly sheetTitle: string;
  readonly detail: FeedDetail;
  readonly createdBy: number;
}

/** Persistence of Google Sheets links. All tenant-facing methods filter by tenant. */
export const sheetLinkRepository = {
  async insert(db: DbOrTx, input: CreateSheetLinkInput): Promise<SheetLinkRow> {
    const [row] = await db.insert(sheetLinks).values(input).returning();
    if (!row) throw new Error("sheet link insert returned no row");
    return row;
  },

  async findById(db: DbOrTx, tenantId: string, id: string): Promise<SheetLinkRow | null> {
    const [row] = await db
      .select()
      .from(sheetLinks)
      .where(and(eq(sheetLinks.tenantId, tenantId), eq(sheetLinks.id, id)))
      .limit(1);
    return row ?? null;
  },

  /** Job lookup by the random link id; the row itself carries the tenant scope afterwards. */
  async findByIdForJob(db: DbOrTx, id: string): Promise<SheetLinkRow | null> {
    const [row] = await db.select().from(sheetLinks).where(eq(sheetLinks.id, id)).limit(1);
    return row ?? null;
  },

  async findByNumber(db: DbOrTx, tenantId: string, number: number): Promise<SheetLinkRow | null> {
    const [row] = await db
      .select()
      .from(sheetLinks)
      .where(and(eq(sheetLinks.tenantId, tenantId), eq(sheetLinks.number, number)))
      .limit(1);
    return row ?? null;
  },

  async listByTenant(db: DbOrTx, tenantId: string): Promise<SheetLinkRow[]> {
    return db
      .select()
      .from(sheetLinks)
      .where(eq(sheetLinks.tenantId, tenantId))
      .orderBy(asc(sheetLinks.number));
  },

  /** Links affected by one channel change: the channel link plus every all-channels link. */
  async listAffectedByChannel(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
  ): Promise<SheetLinkRow[]> {
    return db
      .select()
      .from(sheetLinks)
      .where(
        and(
          eq(sheetLinks.tenantId, tenantId),
          or(eq(sheetLinks.channelId, channelId), isNull(sheetLinks.channelId)),
        ),
      )
      .orderBy(asc(sheetLinks.number));
  },

  /** Cross-tenant fan-out for the nightly full sync of this module's own table. */
  async listAll(db: DbOrTx): Promise<SheetLinkRow[]> {
    return db.select().from(sheetLinks).orderBy(asc(sheetLinks.createdAt), asc(sheetLinks.id));
  },

  async setDetail(
    db: DbOrTx,
    tenantId: string,
    id: string,
    detail: FeedDetail,
  ): Promise<SheetLinkRow | null> {
    const [row] = await db
      .update(sheetLinks)
      .set({ detail })
      .where(and(eq(sheetLinks.tenantId, tenantId), eq(sheetLinks.id, id)))
      .returning();
    return row ?? null;
  },

  async remove(db: DbOrTx, tenantId: string, id: string): Promise<SheetLinkRow | null> {
    const [row] = await db
      .delete(sheetLinks)
      .where(and(eq(sheetLinks.tenantId, tenantId), eq(sheetLinks.id, id)))
      .returning();
    return row ?? null;
  },

  async markSynced(db: DbOrTx, id: string, at: Date): Promise<void> {
    await db
      .update(sheetLinks)
      .set({ lastSyncedAt: at, lastError: null, lastErrorAt: null })
      .where(eq(sheetLinks.id, id));
  },

  async markError(db: DbOrTx, id: string, code: SheetsErrorCode, at: Date): Promise<void> {
    await db
      .update(sheetLinks)
      .set({ lastError: code, lastErrorAt: at })
      .where(eq(sheetLinks.id, id));
  },
};
