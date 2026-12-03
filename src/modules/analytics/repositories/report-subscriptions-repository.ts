import { and, asc, eq, gt } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { reportSubscriptions, type ReportSubscriptionRow } from "../schema.js";

/** Report subscriptions; tenant-scoped except the scheduler's explicit cross-tenant scan. */
export const reportSubscriptionsRepository = {
  async get(
    db: DbOrTx,
    tenantId: string,
    userId: number,
    kind: string,
  ): Promise<ReportSubscriptionRow | null> {
    const [row] = await db
      .select()
      .from(reportSubscriptions)
      .where(
        and(
          eq(reportSubscriptions.tenantId, tenantId),
          eq(reportSubscriptions.telegramUserId, userId),
          eq(reportSubscriptions.kind, kind),
        ),
      );
    return row ?? null;
  },

  async setEnabled(
    db: DbOrTx,
    tenantId: string,
    userId: number,
    kind: string,
    enabled: boolean,
  ): Promise<ReportSubscriptionRow> {
    const now = new Date();
    const [row] = await db
      .insert(reportSubscriptions)
      .values({ tenantId, telegramUserId: userId, kind, enabled, updatedAt: now })
      .onConflictDoUpdate({
        target: [
          reportSubscriptions.tenantId,
          reportSubscriptions.telegramUserId,
          reportSubscriptions.kind,
        ],
        set: { enabled, updatedAt: now },
      })
      .returning();
    if (!row) throw new Error("report subscription upsert returned no row");
    return row;
  },

  /** Cross-tenant by design: the maintenance scheduler fans out every enabled subscription. */
  async listEnabled(db: DbOrTx, kind: string): Promise<ReportSubscriptionRow[]> {
    return db
      .select()
      .from(reportSubscriptions)
      .where(and(eq(reportSubscriptions.kind, kind), eq(reportSubscriptions.enabled, true)))
      .orderBy(asc(reportSubscriptions.createdAt), asc(reportSubscriptions.id));
  },

  /** Cross-tenant keyset page for the daily-summary fan-out. */
  async listEnabledPage(
    db: DbOrTx,
    kind: string,
    afterId: string | null,
    limit: number,
  ): Promise<ReportSubscriptionRow[]> {
    const filters = [eq(reportSubscriptions.kind, kind), eq(reportSubscriptions.enabled, true)];
    if (afterId) filters.push(gt(reportSubscriptions.id, afterId));
    return db
      .select()
      .from(reportSubscriptions)
      .where(and(...filters))
      .orderBy(asc(reportSubscriptions.id))
      .limit(limit);
  },

  /** System-job lookup by id; the job payload intentionally carries no tenant. */
  async byIdForJob(db: DbOrTx, id: string): Promise<ReportSubscriptionRow | null> {
    const [row] = await db.select().from(reportSubscriptions).where(eq(reportSubscriptions.id, id));
    return row ?? null;
  },

  async disable(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .update(reportSubscriptions)
      .set({ enabled: false, updatedAt: new Date() })
      .where(and(eq(reportSubscriptions.tenantId, tenantId), eq(reportSubscriptions.id, id)))
      .returning({ id: reportSubscriptions.id });
    return rows.length > 0;
  },
};
