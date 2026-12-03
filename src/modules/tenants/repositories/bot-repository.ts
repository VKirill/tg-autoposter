import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { bots, type BotRow, type BotStatusValue, type NewBotRow } from "../schema.js";

export type BotPatch = Partial<
  Pick<
    BotRow,
    | "tenantId"
    | "username"
    | "status"
    | "encryptedToken"
    | "tokenUpdatedAt"
    | "webhookSecretHash"
    | "webhookUrlSet"
    | "botInfo"
    | "lastError"
    | "lastErrorAt"
  >
>;

/**
 * Bots with their encrypted tokens. Functions marked "system" are used only by
 * infrastructure adapters, startup and maintenance jobs; everything else is
 * filtered by tenant.
 */
export const botRepository = {
  async insert(db: DbOrTx, row: NewBotRow): Promise<BotRow> {
    const [inserted] = await db.insert(bots).values(row).returning();
    if (!inserted) throw new Error("bot insert returned no row");
    return inserted;
  },

  /** System. */
  async findById(db: DbOrTx, botId: string): Promise<BotRow | null> {
    const [row] = await db.select().from(bots).where(eq(bots.id, botId)).limit(1);
    return row ?? null;
  },

  async findByIdForTenant(db: DbOrTx, tenantId: string, botId: string): Promise<BotRow | null> {
    const [row] = await db
      .select()
      .from(bots)
      .where(and(eq(bots.id, botId), eq(bots.tenantId, tenantId)))
      .limit(1);
    return row ?? null;
  },

  /** System. */
  async findByTelegramBotId(db: DbOrTx, telegramBotId: number): Promise<BotRow | null> {
    const [row] = await db
      .select()
      .from(bots)
      .where(eq(bots.telegramBotId, telegramBotId))
      .limit(1);
    return row ?? null;
  },

  async listByTenant(db: DbOrTx, tenantId: string): Promise<readonly BotRow[]> {
    return db.select().from(bots).where(eq(bots.tenantId, tenantId)).orderBy(asc(bots.createdAt));
  },

  /** System; ordered by id for keyset pagination. */
  async listIdsByStatus(
    db: DbOrTx,
    statuses: readonly BotStatusValue[],
    page: { afterId?: string; limit: number },
  ): Promise<readonly string[]> {
    const statusFilter = inArray(bots.status, [...statuses]);
    const rows = await db
      .select({ id: bots.id })
      .from(bots)
      .where(page.afterId ? and(statusFilter, gt(bots.id, page.afterId)) : statusFilter)
      .orderBy(asc(bots.id))
      .limit(page.limit);
    return rows.map((row) => row.id);
  },

  /** Sets `updatedAt = now()` together with the patch. */
  async update(db: DbOrTx, botId: string, patch: BotPatch): Promise<void> {
    await db
      .update(bots)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(eq(bots.id, botId));
  },
};
