import { and, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { processedMedia, type ProcessedMediaRow } from "../schema.js";

export type ProcessedMediaInsert = Omit<ProcessedMediaRow, "id" | "createdAt">;

export const processedMediaRepository = {
  async listForPost(
    db: DbOrTx,
    tenantId: string,
    postId: string,
    kind: "watermark" | "slideshow",
    settingsHash: string,
  ): Promise<ProcessedMediaRow[]> {
    return db
      .select()
      .from(processedMedia)
      .where(
        and(
          eq(processedMedia.tenantId, tenantId),
          eq(processedMedia.postId, postId),
          eq(processedMedia.kind, kind),
          eq(processedMedia.settingsHash, settingsHash),
        ),
      );
  },

  async insertMany(db: DbOrTx, rows: readonly ProcessedMediaInsert[]): Promise<void> {
    if (rows.length === 0) return;
    await db
      .insert(processedMedia)
      .values([...rows])
      .onConflictDoNothing();
  },
};
