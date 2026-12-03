import { and, eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { reactionCounters, reactionVotes, type ReactionCounterRow } from "../schema.js";

/** Reaction votes and counters; `vote` runs inside one transaction with the counters row locked. */
export const reactionRepository = {
  async lockCounters(tx: DbOrTx, postId: string): Promise<ReactionCounterRow | null> {
    const [row] = await tx
      .select()
      .from(reactionCounters)
      .where(eq(reactionCounters.postId, postId))
      .for("update");
    return row ?? null;
  },

  async findCounters(db: DbOrTx, postId: string): Promise<ReactionCounterRow | null> {
    const [row] = await db
      .select()
      .from(reactionCounters)
      .where(eq(reactionCounters.postId, postId));
    return row ?? null;
  },

  async findVote(tx: DbOrTx, postId: string, telegramUserId: number): Promise<number | null> {
    const [row] = await tx
      .select({ emojiIndex: reactionVotes.emojiIndex })
      .from(reactionVotes)
      .where(
        and(eq(reactionVotes.postId, postId), eq(reactionVotes.telegramUserId, telegramUserId)),
      );
    return row?.emojiIndex ?? null;
  },

  async saveVote(
    tx: DbOrTx,
    input: { postId: string; tenantId: string; telegramUserId: number; emojiIndex: number | null },
  ): Promise<void> {
    if (input.emojiIndex === null) {
      await tx
        .delete(reactionVotes)
        .where(
          and(
            eq(reactionVotes.postId, input.postId),
            eq(reactionVotes.telegramUserId, input.telegramUserId),
          ),
        );
      return;
    }
    await tx
      .insert(reactionVotes)
      .values({
        postId: input.postId,
        tenantId: input.tenantId,
        telegramUserId: input.telegramUserId,
        emojiIndex: input.emojiIndex,
      })
      .onConflictDoUpdate({
        target: [reactionVotes.postId, reactionVotes.telegramUserId],
        set: { emojiIndex: input.emojiIndex, at: new Date() },
      });
  },

  /** `counts` is 1-based in Postgres; a counter never goes below zero. */
  async addToCounter(tx: DbOrTx, postId: string, index: number, delta: 1 | -1): Promise<void> {
    const slot = index + 1;
    await tx.execute(sql`
      UPDATE reaction_counters
      SET counts[${slot}::int] = greatest(coalesce(counts[${slot}::int], 0) + ${delta}::int, 0),
          updated_at = now()
      WHERE post_id = ${postId}::uuid`);
  },
};
