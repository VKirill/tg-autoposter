import { and, count, eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import {
  broadcastDeliveries,
  type AudienceDeliveryStatus,
  type BroadcastDeliveryRow,
} from "../schema.js";

export interface BroadcastDeliveryCounts {
  readonly pending: number;
  readonly sent: number;
  readonly failed: number;
  readonly blocked: number;
  readonly unreachable: number;
}

const ZERO_COUNTS: BroadcastDeliveryCounts = {
  pending: 0,
  sent: 0,
  failed: 0,
  blocked: 0,
  unreachable: 0,
};

export const broadcastDeliveryRepository = {
  async claim(
    db: DbOrTx,
    tenantId: string,
    broadcastId: string,
    telegramUserId: number,
  ): Promise<boolean> {
    const rows = await db
      .insert(broadcastDeliveries)
      .values({ tenantId, broadcastId, telegramUserId })
      .onConflictDoNothing()
      .returning({ broadcastId: broadcastDeliveries.broadcastId });
    return rows.length > 0;
  },

  async finish(
    db: DbOrTx,
    broadcastId: string,
    telegramUserId: number,
    status: AudienceDeliveryStatus,
    errorCode: string | null,
  ): Promise<BroadcastDeliveryRow | null> {
    const [row] = await db
      .update(broadcastDeliveries)
      .set({ status, errorCode, at: new Date() })
      .where(
        and(
          eq(broadcastDeliveries.broadcastId, broadcastId),
          eq(broadcastDeliveries.telegramUserId, telegramUserId),
        ),
      )
      .returning();
    return row ?? null;
  },

  async release(db: DbOrTx, broadcastId: string, telegramUserId: number): Promise<boolean> {
    const rows = await db
      .delete(broadcastDeliveries)
      .where(
        and(
          eq(broadcastDeliveries.broadcastId, broadcastId),
          eq(broadcastDeliveries.telegramUserId, telegramUserId),
          eq(broadcastDeliveries.status, "pending"),
        ),
      )
      .returning({ broadcastId: broadcastDeliveries.broadcastId });
    return rows.length > 0;
  },

  async countByStatus(db: DbOrTx, broadcastId: string): Promise<BroadcastDeliveryCounts> {
    const [row] = await db
      .select({
        pending: count(sql`case when ${broadcastDeliveries.status} = 'pending' then 1 end`),
        sent: count(sql`case when ${broadcastDeliveries.status} = 'sent' then 1 end`),
        failed: count(sql`case when ${broadcastDeliveries.status} = 'failed' then 1 end`),
        blocked: count(sql`case when ${broadcastDeliveries.status} = 'blocked' then 1 end`),
        unreachable: count(sql`case when ${broadcastDeliveries.status} = 'unreachable' then 1 end`),
      })
      .from(broadcastDeliveries)
      .where(eq(broadcastDeliveries.broadcastId, broadcastId));
    return row ?? ZERO_COUNTS;
  },
};
