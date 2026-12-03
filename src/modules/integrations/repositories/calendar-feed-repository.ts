import { and, eq, isNull } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { FeedDetail } from "../models/calendar-feed.js";
import { calendarFeeds, type CalendarFeedRow } from "../schema.js";

export interface CreateCalendarFeedInput {
  readonly tokenHash: string;
  readonly detail: FeedDetail;
  readonly locale: string;
  readonly createdBy: number;
}

export const calendarFeedRepository = {
  async findActiveByChannel(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
  ): Promise<CalendarFeedRow | null> {
    const [row] = await db
      .select()
      .from(calendarFeeds)
      .where(
        and(
          eq(calendarFeeds.tenantId, tenantId),
          eq(calendarFeeds.channelId, channelId),
          isNull(calendarFeeds.revokedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** Global token lookup; the random token itself is the authorization capability. */
  async findActiveByTokenHash(db: DbOrTx, tokenHash: string): Promise<CalendarFeedRow | null> {
    const [row] = await db
      .select()
      .from(calendarFeeds)
      .where(and(eq(calendarFeeds.tokenHash, tokenHash), isNull(calendarFeeds.revokedAt)))
      .limit(1);
    return row ?? null;
  },

  /** Atomically replaces the channel's active link, so regeneration never leaves two active tokens. */
  async createReplacingActive(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    input: CreateCalendarFeedInput,
  ): Promise<CalendarFeedRow> {
    return db.transaction(async (tx) => {
      const revokedAt = new Date();
      await tx
        .update(calendarFeeds)
        .set({ revokedAt })
        .where(
          and(
            eq(calendarFeeds.tenantId, tenantId),
            eq(calendarFeeds.channelId, channelId),
            isNull(calendarFeeds.revokedAt),
          ),
        );
      const [row] = await tx
        .insert(calendarFeeds)
        .values({
          tenantId,
          channelId,
          tokenHash: input.tokenHash,
          detail: input.detail,
          locale: input.locale,
          createdBy: input.createdBy,
        })
        .returning();
      if (!row) throw new Error("calendar feed insert returned no row");
      return row;
    });
  },

  async setDetail(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    detail: FeedDetail,
  ): Promise<CalendarFeedRow | null> {
    const [row] = await db
      .update(calendarFeeds)
      .set({ detail })
      .where(
        and(
          eq(calendarFeeds.tenantId, tenantId),
          eq(calendarFeeds.channelId, channelId),
          isNull(calendarFeeds.revokedAt),
        ),
      )
      .returning();
    return row ?? null;
  },

  async revoke(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    revokedAt: Date,
  ): Promise<CalendarFeedRow | null> {
    const [row] = await db
      .update(calendarFeeds)
      .set({ revokedAt })
      .where(
        and(
          eq(calendarFeeds.tenantId, tenantId),
          eq(calendarFeeds.channelId, channelId),
          isNull(calendarFeeds.revokedAt),
        ),
      )
      .returning();
    return row ?? null;
  },
};
