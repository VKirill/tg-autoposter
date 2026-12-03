import { and, count, eq, sql } from "drizzle-orm";

import type { Database } from "../../../infrastructure/db/index.js";
import { announcementDeliveries, announcements, type AnnouncementRow } from "../schema.js";

export type AnnouncementStatus = AnnouncementRow["status"];
export type AnnouncementDeliveryStatus = "sent" | "failed" | "blocked";

/** Persistence of instance announcements and their at-most-once delivery rows. */
export function createAnnouncementRepository(db: Database) {
  return {
    async create(input: {
      adminId: number;
      sourceChatId: number;
      sourceMessageId: number;
      progressChatId: number;
    }): Promise<AnnouncementRow> {
      const [row] = await db
        .insert(announcements)
        .values({
          createdBy: input.adminId,
          sourceChatId: input.sourceChatId,
          sourceMessageId: input.sourceMessageId,
          progressChatId: input.progressChatId,
        })
        .returning();
      if (!row) throw new Error("announcement insert returned no row");
      return row;
    },

    async get(id: string): Promise<AnnouncementRow | null> {
      const [row] = await db.select().from(announcements).where(eq(announcements.id, id)).limit(1);
      return row ?? null;
    },

    async status(id: string): Promise<AnnouncementStatus | null> {
      const [row] = await db
        .select({ status: announcements.status })
        .from(announcements)
        .where(eq(announcements.id, id))
        .limit(1);
      return row?.status ?? null;
    },

    async start(id: string, total: number): Promise<void> {
      await db
        .update(announcements)
        .set({ status: "sending", total, startedAt: sql`now()` })
        .where(and(eq(announcements.id, id), eq(announcements.status, "draft")));
    },

    async cancel(id: string): Promise<boolean> {
      const rows = await db
        .update(announcements)
        .set({ status: "cancelled", finishedAt: sql`now()` })
        .where(and(eq(announcements.id, id), sql`${announcements.status} in ('draft', 'sending')`))
        .returning({ id: announcements.id });
      return rows.length > 0;
    },

    async saveCursor(id: string, userId: number | null): Promise<void> {
      await db.update(announcements).set({ cursorUserId: userId }).where(eq(announcements.id, id));
    },

    async setProgressMessage(id: string, chatId: number, messageId: number): Promise<void> {
      await db
        .update(announcements)
        .set({ progressChatId: chatId, progressMessageId: messageId })
        .where(eq(announcements.id, id));
    },

    /** True only for the first attempt at this recipient; the row starts as pending. */
    async insertPendingDelivery(id: string, telegramUserId: number): Promise<boolean> {
      const rows = await db
        .insert(announcementDeliveries)
        .values({ announcementId: id, telegramUserId, status: "pending" })
        .onConflictDoNothing()
        .returning({ id: announcementDeliveries.telegramUserId });
      return rows.length > 0;
    },

    async finishDelivery(
      id: string,
      telegramUserId: number,
      status: AnnouncementDeliveryStatus,
      errorCode: string | null,
    ): Promise<void> {
      await db.transaction(async (tx) => {
        await tx
          .update(announcementDeliveries)
          .set({ status, errorCode, at: sql`now()` })
          .where(
            and(
              eq(announcementDeliveries.announcementId, id),
              eq(announcementDeliveries.telegramUserId, telegramUserId),
            ),
          );
        const counter =
          status === "sent"
            ? { sent: sql`${announcements.sent} + 1` }
            : status === "blocked"
              ? { blocked: sql`${announcements.blocked} + 1` }
              : { failed: sql`${announcements.failed} + 1` };
        await tx.update(announcements).set(counter).where(eq(announcements.id, id));
      });
    },

    async countDeliveries(id: string): Promise<number> {
      const [row] = await db
        .select({ count: count() })
        .from(announcementDeliveries)
        .where(eq(announcementDeliveries.announcementId, id));
      return row?.count ?? 0;
    },

    async finish(id: string): Promise<void> {
      await db
        .update(announcements)
        .set({ status: "done", finishedAt: sql`now()` })
        .where(and(eq(announcements.id, id), eq(announcements.status, "sending")));
    },
  };
}

export type AnnouncementRepository = ReturnType<typeof createAnnouncementRepository>;
