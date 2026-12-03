import { and, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { PostDefaultsValue } from "../models/template-values.js";
import { postDefaults, type PostDefaultsRow } from "../schema.js";
import type { TemplateKey } from "./template-repository.js";

/** Default post options of a channel profile. */
export const postDefaultsRepository = {
  async find(db: DbOrTx, key: TemplateKey): Promise<PostDefaultsRow | null> {
    const [row] = await db
      .select()
      .from(postDefaults)
      .where(
        and(
          eq(postDefaults.tenantId, key.tenantId),
          eq(postDefaults.channelId, key.channelId),
          eq(postDefaults.profile, key.profile),
        ),
      );
    return row ?? null;
  },

  async upsert(
    db: DbOrTx,
    key: TemplateKey,
    values: { options: PostDefaultsValue; templateEnabled: boolean },
  ): Promise<PostDefaultsRow> {
    const [row] = await db
      .insert(postDefaults)
      .values({ ...key, ...values })
      .onConflictDoUpdate({
        target: [postDefaults.channelId, postDefaults.profile],
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    if (!row) throw new Error("post defaults upsert returned no row");
    return row;
  },
};
