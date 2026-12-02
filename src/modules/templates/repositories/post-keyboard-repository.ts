import { eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { StoredKeyboard } from "../models/template-values.js";
import {
  postKeyboards,
  reactionCounters,
  type PostKeyboardRow,
  type ReactionCounterRow,
} from "../schema.js";

export interface StoreKeyboardInput {
  readonly postId: string;
  readonly tenantId: string;
  readonly chatId: number;
  readonly messageId: number;
  readonly rows: StoredKeyboard;
}

/** The keyboard of a published post and its reaction counters. */
export const postKeyboardRepository = {
  async store(db: DbOrTx, input: StoreKeyboardInput): Promise<void> {
    await db
      .insert(postKeyboards)
      .values(input)
      .onConflictDoUpdate({
        target: postKeyboards.postId,
        set: {
          chatId: input.chatId,
          messageId: input.messageId,
          rows: input.rows,
          updatedAt: new Date(),
        },
      });
  },

  async find(db: DbOrTx, postId: string): Promise<PostKeyboardRow | null> {
    const [row] = await db.select().from(postKeyboards).where(eq(postKeyboards.postId, postId));
    return row ?? null;
  },

  /** The message is gone; counters stay for statistics. */
  async remove(db: DbOrTx, postId: string): Promise<void> {
    await db.delete(postKeyboards).where(eq(postKeyboards.postId, postId));
  },

  /** Zero counters with the emoji snapshot; a second publish keeps the first counters. */
  async initCounters(
    db: DbOrTx,
    input: { postId: string; tenantId: string; emojis: readonly string[] },
  ): Promise<void> {
    await db
      .insert(reactionCounters)
      .values({
        postId: input.postId,
        tenantId: input.tenantId,
        emojis: [...input.emojis],
        counts: input.emojis.map(() => 0),
      })
      .onConflictDoNothing();
  },

  async findCounters(db: DbOrTx, postId: string): Promise<ReactionCounterRow | null> {
    const [row] = await db
      .select()
      .from(reactionCounters)
      .where(eq(reactionCounters.postId, postId));
    return row ?? null;
  },
};
