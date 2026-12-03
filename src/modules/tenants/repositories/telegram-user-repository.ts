import { eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { telegramUsers, type TelegramUserRow } from "../schema.js";

/** Telegram profiles seen by any bot, with the language chosen in /lang. */
export const telegramUserRepository = {
  async upsertSeen(
    db: DbOrTx,
    user: {
      telegramUserId: number;
      firstName: string;
      username: string | null;
      languageCode: string | null;
    },
  ): Promise<TelegramUserRow> {
    const [row] = await db
      .insert(telegramUsers)
      .values(user)
      .onConflictDoUpdate({
        target: telegramUsers.telegramUserId,
        set: {
          firstName: user.firstName,
          username: user.username,
          languageCode: user.languageCode,
          lastSeenAt: sql`now()`,
        },
      })
      .returning();
    if (!row) throw new Error("telegram user upsert returned no row");
    return row;
  },

  /** `null` returns the user to "follow the Telegram language". */
  async setLanguage(
    db: DbOrTx,
    telegramUserId: number,
    language: "ru" | "en" | null,
  ): Promise<void> {
    await db
      .update(telegramUsers)
      .set({ language })
      .where(eq(telegramUsers.telegramUserId, telegramUserId));
  },

  async findById(db: DbOrTx, telegramUserId: number): Promise<TelegramUserRow | null> {
    const [row] = await db
      .select()
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, telegramUserId))
      .limit(1);
    return row ?? null;
  },
};
