import { and, asc, desc, eq, gte, lt, lte } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { channelMemberSnapshots, type ChannelMemberSnapshotRow } from "../schema.js";

export interface UpsertMemberSnapshotInput {
  readonly tenantId: string;
  readonly channelId: string;
  /** `YYYY-MM-DD` in the channel time zone. */
  readonly date: string;
  readonly membersCount: number;
  readonly capturedAt: Date;
}

/** Daily member-count snapshots; every query filters by `tenantId`. */
export const snapshotsRepository = {
  async upsert(db: DbOrTx, input: UpsertMemberSnapshotInput): Promise<ChannelMemberSnapshotRow> {
    const [row] = await db
      .insert(channelMemberSnapshots)
      .values(input)
      .onConflictDoUpdate({
        target: [channelMemberSnapshots.channelId, channelMemberSnapshots.date],
        set: { membersCount: input.membersCount, capturedAt: input.capturedAt },
      })
      .returning();
    if (!row) throw new Error("member snapshot upsert returned no row");
    return row;
  },

  async latestOnOrBefore(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    date: string,
  ): Promise<ChannelMemberSnapshotRow | null> {
    const [row] = await db
      .select()
      .from(channelMemberSnapshots)
      .where(
        and(
          eq(channelMemberSnapshots.tenantId, tenantId),
          eq(channelMemberSnapshots.channelId, channelId),
          lte(channelMemberSnapshots.date, date),
        ),
      )
      .orderBy(desc(channelMemberSnapshots.date))
      .limit(1);
    return row ?? null;
  },

  async latestBefore(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    date: string,
  ): Promise<ChannelMemberSnapshotRow | null> {
    const [row] = await db
      .select()
      .from(channelMemberSnapshots)
      .where(
        and(
          eq(channelMemberSnapshots.tenantId, tenantId),
          eq(channelMemberSnapshots.channelId, channelId),
          lt(channelMemberSnapshots.date, date),
        ),
      )
      .orderBy(desc(channelMemberSnapshots.date))
      .limit(1);
    return row ?? null;
  },

  /** Earliest snapshot in the inclusive `[from, to]` date range. */
  async earliestBetween(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    from: string,
    to: string,
  ): Promise<ChannelMemberSnapshotRow | null> {
    const [row] = await db
      .select()
      .from(channelMemberSnapshots)
      .where(
        and(
          eq(channelMemberSnapshots.tenantId, tenantId),
          eq(channelMemberSnapshots.channelId, channelId),
          gte(channelMemberSnapshots.date, from),
          lte(channelMemberSnapshots.date, to),
        ),
      )
      .orderBy(asc(channelMemberSnapshots.date))
      .limit(1);
    return row ?? null;
  },
};
