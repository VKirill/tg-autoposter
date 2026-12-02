import { sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { tenantCounters } from "../schema.js";

/** Per-tenant human numbers (`/post123`, `/note45`). */
export const tenantCounterRepository = {
  /** Atomically returns the next number for (`tenantId`, `kind`), starting at 1. */
  async nextNumber(db: DbOrTx, tenantId: string, kind: string): Promise<number> {
    const [row] = await db
      .insert(tenantCounters)
      .values({ tenantId, kind, value: 1 })
      .onConflictDoUpdate({
        target: [tenantCounters.tenantId, tenantCounters.kind],
        set: { value: sql`${tenantCounters.value} + 1` },
      })
      .returning({ value: tenantCounters.value });
    if (!row) throw new Error("tenant counter returned no row");
    return row.value;
  },
};
