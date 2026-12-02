import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { adDeals, advertisers, type AdvertiserRow } from "../schema.js";

export interface InsertAdvertiserInput {
  readonly tenantId: string;
  readonly number: number;
  readonly name: string;
  readonly legalName?: string | null;
  readonly inn?: string | null;
  readonly contact?: string | null;
  readonly notes?: string | null;
  readonly createdBy?: number | null;
}

export interface AdvertiserPatch {
  readonly name?: string;
  readonly legalName?: string | null;
  readonly inn?: string | null;
  readonly contact?: string | null;
  readonly notes?: string | null;
}

export interface AdvertiserTotals {
  readonly advertiserId: string;
  readonly deals: number;
  readonly paidMinor: number;
  readonly unpaidMinor: number;
}

/** Advertiser CRM queries; every query filters by `tenantId`. */
export const advertisersRepository = {
  /**
   * Inserts an advertiser. `number` is allocated by the service through
   * `TenantDirectory.nextTenantNumber(tx, tenantId, "advertiser")` in the same transaction.
   */
  async insert(db: DbOrTx, input: InsertAdvertiserInput): Promise<AdvertiserRow> {
    const [row] = await db.insert(advertisers).values(input).returning();
    if (!row) throw new Error("advertiser insert returned no row");
    return row;
  },

  async byNumber(db: DbOrTx, tenantId: string, number: number): Promise<AdvertiserRow | null> {
    const [row] = await db
      .select()
      .from(advertisers)
      .where(and(eq(advertisers.tenantId, tenantId), eq(advertisers.number, number)));
    return row ?? null;
  },

  async byId(db: DbOrTx, tenantId: string, id: string): Promise<AdvertiserRow | null> {
    const [row] = await db
      .select()
      .from(advertisers)
      .where(and(eq(advertisers.tenantId, tenantId), eq(advertisers.id, id)));
    return row ?? null;
  },

  /** Ordered by the latest deal first, then by name; advertisers without deals go last. */
  async listPage(
    db: DbOrTx,
    tenantId: string,
    offset: number,
    limit: number,
  ): Promise<AdvertiserRow[]> {
    const rows = await db
      .select({ advertiser: advertisers })
      .from(advertisers)
      .leftJoin(
        adDeals,
        and(eq(adDeals.advertiserId, advertisers.id), eq(adDeals.tenantId, tenantId)),
      )
      .where(eq(advertisers.tenantId, tenantId))
      .groupBy(advertisers.id)
      .orderBy(sql`max(${adDeals.createdAt}) desc nulls last`, asc(advertisers.name))
      .offset(offset)
      .limit(limit);
    return rows.map((row) => row.advertiser);
  },

  async recent(db: DbOrTx, tenantId: string, limit: number): Promise<AdvertiserRow[]> {
    return db
      .select()
      .from(advertisers)
      .where(eq(advertisers.tenantId, tenantId))
      .orderBy(desc(advertisers.createdAt))
      .limit(limit);
  },

  async count(db: DbOrTx, tenantId: string): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(advertisers)
      .where(eq(advertisers.tenantId, tenantId));
    return row?.value ?? 0;
  },

  async update(
    db: DbOrTx,
    tenantId: string,
    id: string,
    patch: AdvertiserPatch,
  ): Promise<AdvertiserRow | null> {
    const [row] = await db
      .update(advertisers)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(advertisers.tenantId, tenantId), eq(advertisers.id, id)))
      .returning();
    return row ?? null;
  },

  async delete(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(advertisers)
      .where(and(eq(advertisers.tenantId, tenantId), eq(advertisers.id, id)))
      .returning({ id: advertisers.id });
    return rows.length > 0;
  },

  /** Returns one totals row for every requested advertiser, including advertisers without deals. */
  async totals(
    db: DbOrTx,
    tenantId: string,
    advertiserIds: readonly string[],
  ): Promise<AdvertiserTotals[]> {
    if (advertiserIds.length === 0) return [];
    const rows = await db
      .select({
        advertiserId: advertisers.id,
        deals: count(adDeals.id),
        paidMinor: sql<
          number | string | bigint
        >`coalesce(sum(${adDeals.priceMinor}) filter (where ${adDeals.paid}), 0)`,
        unpaidMinor: sql<
          number | string | bigint
        >`coalesce(sum(${adDeals.priceMinor}) filter (where ${adDeals.paid} = false), 0)`,
      })
      .from(advertisers)
      .leftJoin(
        adDeals,
        and(eq(adDeals.advertiserId, advertisers.id), eq(adDeals.tenantId, tenantId)),
      )
      .where(and(eq(advertisers.tenantId, tenantId), inArray(advertisers.id, [...advertiserIds])))
      .groupBy(advertisers.id);
    return rows.map((row) => ({
      advertiserId: row.advertiserId,
      deals: row.deals,
      paidMinor: Number(row.paidMinor),
      unpaidMinor: Number(row.unpaidMinor),
    }));
  },
};
