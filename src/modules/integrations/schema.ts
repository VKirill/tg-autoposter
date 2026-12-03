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
export const integrationSecretKind = pgEnum("integration_secret_kind", ["notion"]);

const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

/** A public Google Calendar shared with the instance service account for one channel. */
export const calendarLinks = pgTable(
  "calendar_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    channelId: uuid().notNull(),
    botId: uuid().notNull(),
    calendarId: text().notNull(),
    calendarSummary: text().notNull(),
    locale: text().notNull(),
    createdBy: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
    lastSyncedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** One of the CalendarErrorCode values; null after a successful sync. */
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("calendar_links_tenant_idx").on(table.tenantId),
    uniqueIndex("calendar_links_channel_uq").on(table.channelId),
  ],
);

export type CalendarLinkRow = typeof calendarLinks.$inferSelect;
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

/** Per-user integration secrets, encrypted with the infrastructure secret box. */
export const integrationSecrets = pgTable(
  "integration_secrets",
  {
    id: uuid().primaryKey(),
    tenantId: uuid().notNull(),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    kind: integrationSecretKind().notNull(),
    encryptedValue: text().notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("integration_secrets_tenant_idx").on(table.tenantId),
    uniqueIndex("integration_secrets_tenant_user_kind_uq").on(
      table.tenantId,
      table.telegramUserId,
      table.kind,
    ),
  ],
);

export type IntegrationSecretRow = typeof integrationSecrets.$inferSelect;
export type IntegrationSecretKind = (typeof integrationSecretKind.enumValues)[number];
