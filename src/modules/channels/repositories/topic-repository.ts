import { and, asc, eq, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { channelTopics, type ChannelTopicRow } from "../schema.js";

export interface UpsertTopicInput {
  readonly tenantId: string;
  readonly channelId: string;
  readonly threadId: number;
  readonly name: string | null;
}

/** Forum topics seen in a channel. A known name is never overwritten with `null`. */
export const topicRepository = {
  async upsertTopic(db: DbOrTx, input: UpsertTopicInput): Promise<void> {
    await db
      .insert(channelTopics)
      .values({ ...input, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [channelTopics.channelId, channelTopics.threadId],
        set: {
          name: sql`coalesce(excluded.name, ${channelTopics.name})`,
          updatedAt: new Date(),
        },
      });
  },

  async listTopics(db: DbOrTx, tenantId: string, channelId: string): Promise<ChannelTopicRow[]> {
    return db
      .select()
      .from(channelTopics)
      .where(and(eq(channelTopics.tenantId, tenantId), eq(channelTopics.channelId, channelId)))
      .orderBy(asc(channelTopics.name), asc(channelTopics.threadId));
  },

  async removeTopic(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    threadId: number,
  ): Promise<boolean> {
    const rows = await db
      .delete(channelTopics)
      .where(
        and(
          eq(channelTopics.tenantId, tenantId),
          eq(channelTopics.channelId, channelId),
          eq(channelTopics.threadId, threadId),
        ),
      )
      .returning({ threadId: channelTopics.threadId });
    return rows.length > 0;
  },
};
