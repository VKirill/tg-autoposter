import {
  bigint,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/** Instance-level announcement tables; they deliberately have no tenant id. */
export const announcements = pgTable(
  "announcements",
  {
    id: uuid().primaryKey().defaultRandom(),
    createdBy: bigint({ mode: "number" }).notNull(),
    sourceChatId: bigint({ mode: "number" }).notNull(),
    sourceMessageId: integer().notNull(),
    status: text({ enum: ["draft", "sending", "done", "cancelled"] })
      .notNull()
      .default("draft"),
    total: integer().notNull().default(0),
    sent: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    blocked: integer().notNull().default(0),
    cursorUserId: bigint({ mode: "number" }),
    progressChatId: bigint({ mode: "number" }).notNull(),
    progressMessageId: integer(),
    createdAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    startedAt: timestamp({ withTimezone: true, mode: "date" }),
    finishedAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [index("announcements_status_idx").on(table.status)],
);

export const announcementDeliveries = pgTable(
  "announcement_deliveries",
  {
    announcementId: uuid()
      .notNull()
      .references(() => announcements.id, { onDelete: "cascade" }),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    status: text({ enum: ["pending", "sent", "failed", "blocked"] }).notNull(),
    errorCode: text(),
    at: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.announcementId, table.telegramUserId] })],
);

export type AnnouncementRow = typeof announcements.$inferSelect;
export type NewAnnouncementRow = typeof announcements.$inferInsert;
export type AnnouncementDeliveryRow = typeof announcementDeliveries.$inferSelect;
