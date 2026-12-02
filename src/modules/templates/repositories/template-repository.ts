import { and, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { TemplateProfile } from "../models/template-values.js";
import { channelTemplates, type ChannelTemplateRow } from "../schema.js";

/** Writable columns of a channel template. */
export type TemplatePatch = Partial<
  Pick<
    ChannelTemplateRow,
    "signature" | "buttons" | "commentsButton" | "reactions" | "trackClicks" | "watermark"
  >
>;

export interface TemplateKey {
  readonly tenantId: string;
  readonly channelId: string;
  readonly profile: TemplateProfile;
}

/** One row per `(channel, profile)`; writes upsert it. */
export const templateRepository = {
  async find(db: DbOrTx, key: TemplateKey): Promise<ChannelTemplateRow | null> {
    const [row] = await db
      .select()
      .from(channelTemplates)
      .where(
        and(
          eq(channelTemplates.tenantId, key.tenantId),
          eq(channelTemplates.channelId, key.channelId),
          eq(channelTemplates.profile, key.profile),
        ),
      );
    return row ?? null;
  },

  async upsert(db: DbOrTx, key: TemplateKey, patch: TemplatePatch): Promise<ChannelTemplateRow> {
    const [row] = await db
      .insert(channelTemplates)
      .values({ ...key, ...patch })
      .onConflictDoUpdate({
        target: [channelTemplates.channelId, channelTemplates.profile],
        set: { ...patch, updatedAt: new Date() },
      })
      .returning();
    if (!row) throw new Error("template upsert returned no row");
    return row;
  },
};
