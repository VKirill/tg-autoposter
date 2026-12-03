import { count, eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { HiddenContentValue } from "../models/template-values.js";
import { hiddenReveals, hiddenTexts, type HiddenTextRow } from "../schema.js";

/** Hidden continuation of a post and who opened it. */
export const hiddenTextRepository = {
  async find(db: DbOrTx, postId: string): Promise<HiddenTextRow | null> {
    const [row] = await db.select().from(hiddenTexts).where(eq(hiddenTexts.postId, postId));
    return row ?? null;
  },

  async upsert(
    db: DbOrTx,
    input: { postId: string; tenantId: string; buttonText: string; content: HiddenContentValue },
  ): Promise<void> {
    await db
      .insert(hiddenTexts)
      .values(input)
      .onConflictDoUpdate({
        target: hiddenTexts.postId,
        set: { buttonText: input.buttonText, content: input.content, updatedAt: new Date() },
      });
  },

  async remove(db: DbOrTx, postId: string): Promise<void> {
    await db.delete(hiddenTexts).where(eq(hiddenTexts.postId, postId));
  },

  /** Every click counts; a user is stored once. */
  async recordReveal(
    db: DbOrTx,
    input: { postId: string; tenantId: string; telegramUserId: number },
  ): Promise<void> {
    await db.insert(hiddenReveals).values(input).onConflictDoNothing();
    await db
      .update(hiddenTexts)
      .set({ revealCount: sql`${hiddenTexts.revealCount} + 1` })
      .where(eq(hiddenTexts.postId, input.postId));
  },

  async countUsers(db: DbOrTx, postId: string): Promise<number> {
    const [row] = await db
      .select({ users: count() })
      .from(hiddenReveals)
      .where(eq(hiddenReveals.postId, postId));
    return row?.users ?? 0;
  },
};
