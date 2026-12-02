import { and, desc, eq, inArray } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { adDeals, type AdDealRow, type AdLabelConfig } from "../schema.js";

export interface AdDealPatch {
  readonly advertiserId?: string | null;
  readonly priceMinor?: number;
  readonly currency?: string;
  readonly paid?: boolean;
  readonly paidAt?: Date | null;
  readonly erid?: string | null;
  readonly adLabel?: AdLabelConfig;
}

/** Ad deal queries; every query filters by `tenantId`. */
export const adDealsRepository = {
  /** Creates the default deal once per post, then reads the row that won the race. */
  async ensureForPost(
    db: DbOrTx,
    tenantId: string,
    postId: string,
    createdBy: number | null,
  ): Promise<AdDealRow> {
    await db
      .insert(adDeals)
      .values({ tenantId, postId, createdBy })
      .onConflictDoNothing({ target: adDeals.postId });
    const row = await findByPost(db, tenantId, postId);
    if (!row) throw new Error("ad deal ensure returned no row");
    return row;
  },

  async byPostId(db: DbOrTx, tenantId: string, postId: string): Promise<AdDealRow | null> {
    return findByPost(db, tenantId, postId);
  },

  async byPostIds(db: DbOrTx, tenantId: string, postIds: readonly string[]): Promise<AdDealRow[]> {
    if (postIds.length === 0) return [];
    return db
      .select()
      .from(adDeals)
      .where(and(eq(adDeals.tenantId, tenantId), inArray(adDeals.postId, [...postIds])));
  },

  async update(
    db: DbOrTx,
    tenantId: string,
    postId: string,
    patch: AdDealPatch,
  ): Promise<AdDealRow | null> {
    const [row] = await db
      .update(adDeals)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(adDeals.tenantId, tenantId), eq(adDeals.postId, postId)))
      .returning();
    return row ?? null;
  },

  async deleteForPost(db: DbOrTx, tenantId: string, postId: string): Promise<boolean> {
    const rows = await db
      .delete(adDeals)
      .where(and(eq(adDeals.tenantId, tenantId), eq(adDeals.postId, postId)))
      .returning({ id: adDeals.id });
    return rows.length > 0;
  },

  async listForAdvertiser(
    db: DbOrTx,
    tenantId: string,
    advertiserId: string,
    limit: number,
  ): Promise<AdDealRow[]> {
    return db
      .select()
      .from(adDeals)
      .where(and(eq(adDeals.tenantId, tenantId), eq(adDeals.advertiserId, advertiserId)))
      .orderBy(desc(adDeals.createdAt))
      .limit(limit);
  },
};

async function findByPost(db: DbOrTx, tenantId: string, postId: string): Promise<AdDealRow | null> {
  const [row] = await db
    .select()
    .from(adDeals)
    .where(and(eq(adDeals.tenantId, tenantId), eq(adDeals.postId, postId)));
  return row ?? null;
}
