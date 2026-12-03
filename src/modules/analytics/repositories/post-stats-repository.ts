import { and, asc, eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { postStats, type PostStatsRow, type StatsCheckpoint } from "../schema.js";

export interface InsertPostStatsInput {
  readonly tenantId: string;
  readonly postId: string;
  readonly checkpoint: StatsCheckpoint;
  readonly capturedAt: Date;
  readonly views?: number | null;
  readonly forwards?: number | null;
  readonly reactions?: Record<string, number> | null;
  readonly clicks?: number | null;
}

/** Post statistics checkpoints; every query filters by `tenantId`. */
export const postStatsRepository = {
  /**
   * Inserts a checkpoint row. Non-manual checkpoints are unique per post through
   * the partial index, so a duplicate insert returns `null`; `manual` rows may repeat.
   */
  async insert(db: DbOrTx, input: InsertPostStatsInput): Promise<PostStatsRow | null> {
    const [row] = await db
      .insert(postStats)
      .values(input)
      .onConflictDoNothing({
        target: [postStats.postId, postStats.checkpoint],
        where: sql`${postStats.checkpoint} <> 'manual'`,
      })
      .returning();
    return row ?? null;
  },

  async forPost(db: DbOrTx, tenantId: string, postId: string): Promise<PostStatsRow[]> {
    return db
      .select()
      .from(postStats)
      .where(and(eq(postStats.tenantId, tenantId), eq(postStats.postId, postId)))
      .orderBy(asc(postStats.capturedAt));
  },
};
