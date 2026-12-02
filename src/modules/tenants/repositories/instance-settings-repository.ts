import { eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { instanceSettings } from "../schema.js";

/** Instance-wide key/value settings (`INSTANCE_SETTING_KEYS`). */
export const instanceSettingsRepository = {
  async get<T>(db: DbOrTx, key: string): Promise<T | null> {
    const [row] = await db
      .select({ value: instanceSettings.value })
      .from(instanceSettings)
      .where(eq(instanceSettings.key, key))
      .limit(1);
    return row ? (row.value as T) : null;
  },

  async set(db: DbOrTx, key: string, value: unknown): Promise<void> {
    await db
      .insert(instanceSettings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: instanceSettings.key,
        set: { value, updatedAt: sql`now()` },
      });
  },

  /** True when this call created the key; false when it already existed. */
  async setIfAbsent(db: DbOrTx, key: string, value: unknown): Promise<boolean> {
    const rows = await db
      .insert(instanceSettings)
      .values({ key, value })
      .onConflictDoNothing({ target: instanceSettings.key })
      .returning({ key: instanceSettings.key });
    return rows.length > 0;
  },
};
