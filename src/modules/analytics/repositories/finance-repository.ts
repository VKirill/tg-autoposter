import { and, desc, eq, gte, lt, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { financeEntries, type FinanceEntryRow, type FinanceKind } from "../schema.js";

export interface InsertFinanceEntryInput {
  readonly tenantId: string;
  readonly number: number;
  readonly channelId: string;
  /** `YYYY-MM-DD` in the channel time zone. */
  readonly date: string;
  readonly kind: FinanceKind;
  readonly amountMinor: number;
  readonly currency?: string;
  readonly category: string;
  readonly comment?: string | null;
  readonly createdBy: number;
}

export interface FinanceSums {
  readonly incomeMinor: number;
  readonly expenseMinor: number;
}

/** Finance entry queries; every query filters by `tenantId`. */
export const financeRepository = {
  /**
   * Inserts an income/expense entry. `number` is allocated by the service through
   * `TenantDirectory.nextTenantNumber(tx, tenantId, "finance_entry")` in the same transaction.
   */
  async insert(db: DbOrTx, input: InsertFinanceEntryInput): Promise<FinanceEntryRow> {
    const [row] = await db.insert(financeEntries).values(input).returning();
    if (!row) throw new Error("finance entry insert returned no row");
    return row;
  },

  /** Entries in `[fromDate, toDate)`, newest first. Dates are `YYYY-MM-DD` in channel time. */
  async listForMonth(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    fromDate: string,
    toDate: string,
  ): Promise<FinanceEntryRow[]> {
    return db
      .select()
      .from(financeEntries)
      .where(
        and(
          eq(financeEntries.tenantId, tenantId),
          eq(financeEntries.channelId, channelId),
          gte(financeEntries.date, fromDate),
          lt(financeEntries.date, toDate),
        ),
      )
      .orderBy(desc(financeEntries.date), desc(financeEntries.number));
  },

  async byNumber(db: DbOrTx, tenantId: string, number: number): Promise<FinanceEntryRow | null> {
    const [row] = await db
      .select()
      .from(financeEntries)
      .where(and(eq(financeEntries.tenantId, tenantId), eq(financeEntries.number, number)));
    return row ?? null;
  },

  async delete(db: DbOrTx, tenantId: string, number: number): Promise<boolean> {
    const rows = await db
      .delete(financeEntries)
      .where(and(eq(financeEntries.tenantId, tenantId), eq(financeEntries.number, number)))
      .returning({ id: financeEntries.id });
    return rows.length > 0;
  },

  /** RUB-only sums in `[fromDate, toDate)`; other currencies are reported separately later. */
  async sums(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    fromDate: string,
    toDate: string,
  ): Promise<FinanceSums> {
    const [row] = await db
      .select({
        incomeMinor: sql<
          number | string | bigint
        >`coalesce(sum(${financeEntries.amountMinor}) filter (where ${financeEntries.kind} = 'income'), 0)`,
        expenseMinor: sql<
          number | string | bigint
        >`coalesce(sum(${financeEntries.amountMinor}) filter (where ${financeEntries.kind} = 'expense'), 0)`,
      })
      .from(financeEntries)
      .where(
        and(
          eq(financeEntries.tenantId, tenantId),
          eq(financeEntries.channelId, channelId),
          eq(financeEntries.currency, "RUB"),
          gte(financeEntries.date, fromDate),
          lt(financeEntries.date, toDate),
        ),
      );
    return {
      incomeMinor: Number(row?.incomeMinor ?? 0),
      expenseMinor: Number(row?.expenseMinor ?? 0),
    };
  },
};
