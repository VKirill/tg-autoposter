import { and, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { joinSettings, type JoinSettingsRow } from "../schema.js";

export interface JoinSettingsPatch {
  readonly autoApprove?: boolean;
  readonly approveDelaySeconds?: number;
  readonly welcomeEnabled?: boolean;
  readonly startButtonEnabled?: boolean;
}

export const joinSettingsRepository = {
  async get(db: DbOrTx, tenantId: string, channelId: string): Promise<JoinSettingsRow | null> {
    const [row] = await db
      .select()
      .from(joinSettings)
      .where(and(eq(joinSettings.tenantId, tenantId), eq(joinSettings.channelId, channelId)));
    return row ?? null;
  },

  async upsert(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    patch: JoinSettingsPatch,
  ): Promise<JoinSettingsRow> {
    const now = new Date();
    const [row] = await db
      .insert(joinSettings)
      .values({ tenantId, channelId, ...patch, updatedAt: now })
      .onConflictDoUpdate({
        target: joinSettings.channelId,
        set: { ...patch, updatedAt: now },
        setWhere: eq(joinSettings.tenantId, tenantId),
      })
      .returning();
    if (!row) throw new Error("join settings upsert returned no row");
    return row;
  },
};
