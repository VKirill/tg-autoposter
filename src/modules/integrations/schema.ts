import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const integrationDetail = pgEnum("integration_detail", ["busy", "type", "title"]);

const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

/** Secret client-calendar links of one channel. Only the token hash is stored. */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    channelId: uuid().notNull(),
    tokenHash: text().notNull(),
    detail: integrationDetail().notNull().default("busy"),
    locale: text().notNull(),
    createdBy: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("calendar_feeds_tenant_idx").on(table.tenantId),
    uniqueIndex("calendar_feeds_token_hash_uq").on(table.tokenHash),
    uniqueIndex("calendar_feeds_active_channel_uq")
      .on(table.channelId)
      .where(sql`${table.revokedAt} is null`),
  ],
);

export type CalendarFeedRow = typeof calendarFeeds.$inferSelect;
export type IntegrationDetail = (typeof integrationDetail.enumValues)[number];

/** A spreadsheet shared with the instance service account and kept in sync. */
export const sheetLinks = pgTable(
  "sheet_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    number: integer().notNull(),
    botId: uuid().notNull(),
    /** Null means all active channels of the tenant bot. */
    channelId: uuid(),
    spreadsheetId: text().notNull(),
    spreadsheetTitle: text().notNull(),
    sheetTitle: text().notNull(),
    detail: integrationDetail().notNull().default("busy"),
    createdBy: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
    lastSyncedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** One of the SheetsErrorCode values; null after a successful sync. */
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("sheet_links_tenant_idx").on(table.tenantId),
    uniqueIndex("sheet_links_tenant_number_uq").on(table.tenantId, table.number),
    uniqueIndex("sheet_links_tenant_spreadsheet_uq").on(table.tenantId, table.spreadsheetId),
  ],
);

export type SheetLinkRow = typeof sheetLinks.$inferSelect;
