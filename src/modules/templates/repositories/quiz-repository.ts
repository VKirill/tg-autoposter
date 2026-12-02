import { and, count, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { quizAnswers, quizzes, type QuizRow } from "../schema.js";

/** Quiz options of a post and one answer per user. */
export const quizRepository = {
  async find(db: DbOrTx, postId: string): Promise<QuizRow | null> {
    const [row] = await db.select().from(quizzes).where(eq(quizzes.postId, postId));
    return row ?? null;
  },

  async upsert(
    db: DbOrTx,
    input: {
      postId: string;
      tenantId: string;
      options: readonly string[];
      correctIndex: number;
      explanation: string | null;
    },
  ): Promise<void> {
    const values = { ...input, options: [...input.options] };
    await db
      .insert(quizzes)
      .values(values)
      .onConflictDoUpdate({
        target: quizzes.postId,
        set: {
          options: values.options,
          correctIndex: values.correctIndex,
          explanation: values.explanation,
          updatedAt: new Date(),
        },
      });
  },

  /** Also drops the answers: they belong to the old options. */
  async remove(db: DbOrTx, postId: string): Promise<void> {
    await db.delete(quizAnswers).where(eq(quizAnswers.postId, postId));
    await db.delete(quizzes).where(eq(quizzes.postId, postId));
  },

  /** The stored option index; equals `optionIndex` only for the first answer. */
  async answer(
    db: DbOrTx,
    input: { postId: string; tenantId: string; telegramUserId: number; optionIndex: number },
  ): Promise<{ first: boolean; chosen: number }> {
    const inserted = await db
      .insert(quizAnswers)
      .values(input)
      .onConflictDoNothing()
      .returning({ optionIndex: quizAnswers.optionIndex });
    if (inserted[0]) return { first: true, chosen: inserted[0].optionIndex };
    const [existing] = await db
      .select({ optionIndex: quizAnswers.optionIndex })
      .from(quizAnswers)
      .where(
        and(
          eq(quizAnswers.postId, input.postId),
          eq(quizAnswers.telegramUserId, input.telegramUserId),
        ),
      );
    return { first: false, chosen: existing?.optionIndex ?? input.optionIndex };
  },

  async countByOption(db: DbOrTx, postId: string): Promise<Map<number, number>> {
    const rows = await db
      .select({ optionIndex: quizAnswers.optionIndex, total: count() })
      .from(quizAnswers)
      .where(eq(quizAnswers.postId, postId))
      .groupBy(quizAnswers.optionIndex);
    return new Map(rows.map((row) => [row.optionIndex, row.total]));
  },
};
