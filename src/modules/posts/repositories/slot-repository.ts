import { and, asc, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { SlotProfile } from "../models/post-status.js";
import { slots, type SlotRow } from "../schema.js";

export interface InsertSlotInput {
  readonly tenantId: string;
  readonly channelId: string;
  readonly weekday: number;
  readonly minuteOfDay: number;
  readonly profile: SlotProfile;
}

/** Weekly publishing grid of a channel. */
export const slotRepository = {
  /** Inserts new slots; existing ones are kept. Returns how many were added. */
  async insertSlots(db: DbOrTx, rows: readonly InsertSlotInput[]): Promise<number> {
    if (rows.length === 0) return 0;
    const inserted = await db
      .insert(slots)
      .values([...rows])
      .onConflictDoNothing()
      .returning({ id: slots.id });
    return inserted.length;
  },

  async listSlots(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    profile?: SlotProfile,
  ): Promise<SlotRow[]> {
    const filters = [eq(slots.tenantId, tenantId), eq(slots.channelId, channelId)];
    if (profile) filters.push(eq(slots.profile, profile));
    return db
      .select()
      .from(slots)
      .where(and(...filters))
      .orderBy(asc(slots.weekday), asc(slots.minuteOfDay));
  },

  async findSlotById(db: DbOrTx, tenantId: string, id: string): Promise<SlotRow | null> {
    const [row] = await db
      .select()
      .from(slots)
      .where(and(eq(slots.tenantId, tenantId), eq(slots.id, id)));
    return row ?? null;
  },

  async deleteSlot(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(slots)
      .where(and(eq(slots.tenantId, tenantId), eq(slots.id, id)))
      .returning({ id: slots.id });
    return rows.length > 0;
  },
};
