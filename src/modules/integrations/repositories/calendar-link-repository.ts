import { and, asc, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { CalendarErrorCode } from "../../../infrastructure/google/index.js";
import { calendarLinks, type CalendarLinkRow } from "../schema.js";

export interface UpsertCalendarLinkInput {
  readonly tenantId: string;
  readonly channelId: string;
  readonly botId: string;
  readonly calendarId: string;
  readonly calendarSummary: string;
  readonly locale: string;
  readonly createdBy: number;
}

/** Persistence of Google Calendar links. Tenant-facing methods always filter by tenant. */
export const calendarLinkRepository = {
  /** One calendar per channel; connecting again replaces the calendar id and summary. */
  async upsertForChannel(db: DbOrTx, input: UpsertCalendarLinkInput): Promise<CalendarLinkRow> {
    const [row] = await db
      .insert(calendarLinks)
      .values(input)
      .onConflictDoUpdate({
        target: calendarLinks.channelId,
        set: {
          tenantId: input.tenantId,
          botId: input.botId,
          calendarId: input.calendarId,
          calendarSummary: input.calendarSummary,
          locale: input.locale,
          createdBy: input.createdBy,
          lastSyncedAt: null,
          lastError: null,
          lastErrorAt: null,
        },
      })
      .returning();
    if (!row) throw new Error("calendar link upsert returned no row");
    return row;
  },

  async findByChannel(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
  ): Promise<CalendarLinkRow | null> {
    const [row] = await db
      .select()
      .from(calendarLinks)
      .where(and(eq(calendarLinks.tenantId, tenantId), eq(calendarLinks.channelId, channelId)))
      .limit(1);
    return row ?? null;
  },

  /** Job lookup by the random link id; the row itself carries the tenant scope afterwards. */
  async findByIdForJob(db: DbOrTx, id: string): Promise<CalendarLinkRow | null> {
    const [row] = await db.select().from(calendarLinks).where(eq(calendarLinks.id, id)).limit(1);
    return row ?? null;
  },

  /** Cross-tenant fan-out for the nightly reconcile of this module's own table. */
  async listAll(db: DbOrTx): Promise<CalendarLinkRow[]> {
    return db
      .select()
      .from(calendarLinks)
      .orderBy(asc(calendarLinks.createdAt), asc(calendarLinks.id));
  },

  async remove(db: DbOrTx, tenantId: string, id: string): Promise<CalendarLinkRow | null> {
    const [row] = await db
      .delete(calendarLinks)
      .where(and(eq(calendarLinks.tenantId, tenantId), eq(calendarLinks.id, id)))
      .returning();
    return row ?? null;
  },

  async markSynced(db: DbOrTx, id: string, at: Date): Promise<void> {
    await db
      .update(calendarLinks)
      .set({ lastSyncedAt: at, lastError: null, lastErrorAt: null })
      .where(eq(calendarLinks.id, id));
  },

  async markError(db: DbOrTx, id: string, code: CalendarErrorCode, at: Date): Promise<void> {
    await db
      .update(calendarLinks)
      .set({ lastError: code, lastErrorAt: at })
      .where(eq(calendarLinks.id, id));
  },
};
