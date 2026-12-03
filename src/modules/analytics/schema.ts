import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Tables of the analytics module. `tenant_id`, `post_id` and `channel_id` are
 * plain columns: no foreign keys cross module boundaries.
 */
const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

export const FINANCE_KINDS = ["income", "expense"] as const;
export type FinanceKind = (typeof FINANCE_KINDS)[number];

export const STATS_CHECKPOINTS = ["1h", "24h", "48h", "manual"] as const;
export type StatsCheckpoint = (typeof STATS_CHECKPOINTS)[number];

export type AdLabelConfig = { readonly enabled: boolean; readonly customText?: string };

export const advertisers = pgTable(
  "advertisers",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    number: integer().notNull(),
    name: text().notNull(),
    legalName: text(),
    inn: text(),
    contact: text(),
    notes: text(),
    createdBy: bigint({ mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("advertisers_tenant_id_idx").on(table.tenantId),
    uniqueIndex("advertisers_tenant_number_uq").on(table.tenantId, table.number),
    index("advertisers_tenant_name_idx").on(table.tenantId, table.name),
  ],
);

export const adDeals = pgTable(
  "ad_deals",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    postId: uuid().notNull(),
    advertiserId: uuid().references(() => advertisers.id, { onDelete: "set null" }),
    priceMinor: bigint({ mode: "number" }).notNull().default(0),
    currency: text().notNull().default("RUB"),
    paid: boolean().notNull().default(false),
    paidAt: timestamp({ withTimezone: true, mode: "date" }),
    erid: text(),
    adLabel: jsonb().notNull().default({ enabled: true }).$type<AdLabelConfig>(),
    createdBy: bigint({ mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("ad_deals_tenant_id_idx").on(table.tenantId),
    uniqueIndex("ad_deals_post_uq").on(table.postId),
    index("ad_deals_advertiser_idx").on(table.advertiserId),
  ],
);

export const financeEntries = pgTable(
  "finance_entries",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    number: integer().notNull(),
    channelId: uuid().notNull(),
    /** `YYYY-MM-DD` in the channel time zone. */
    date: date({ mode: "string" }).notNull(),
    kind: text({ enum: FINANCE_KINDS }).notNull(),
    amountMinor: bigint({ mode: "number" }).notNull(),
    currency: text().notNull().default("RUB"),
    category: text().notNull(),
    comment: text(),
    createdBy: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("finance_entries_tenant_id_idx").on(table.tenantId),
    uniqueIndex("finance_entries_tenant_number_uq").on(table.tenantId, table.number),
    index("finance_entries_tenant_channel_date_idx").on(
      table.tenantId,
      table.channelId,
      table.date,
    ),
  ],
);

export const channelMemberSnapshots = pgTable(
  "channel_member_snapshots",
  {
    channelId: uuid().notNull(),
    tenantId: uuid().notNull(),
    /** `YYYY-MM-DD` in the channel time zone. */
    date: date({ mode: "string" }).notNull(),
    membersCount: integer().notNull(),
    capturedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.date] }),
    index("channel_member_snapshots_tenant_id_idx").on(table.tenantId),
  ],
);

export const postStats = pgTable(
  "post_stats",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    postId: uuid().notNull(),
    checkpoint: text({ enum: STATS_CHECKPOINTS }).notNull(),
    capturedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    views: integer(),
    forwards: integer(),
    reactions: jsonb().$type<Record<string, number>>(),
    clicks: integer(),
  },
  (table) => [
    index("post_stats_tenant_id_idx").on(table.tenantId),
    index("post_stats_post_idx").on(table.postId),
    uniqueIndex("post_stats_post_checkpoint_uq")
      .on(table.postId, table.checkpoint)
      .where(sql`${table.checkpoint} <> 'manual'`),
  ],
);

export const trackedLinks = pgTable(
  "tracked_links",
  {
    /** 8 chars from `[0-9A-Za-z]`; unguessable and public by design. */
    code: text().primaryKey(),
    tenantId: uuid().notNull(),
    postId: uuid().notNull(),
    buttonIndex: integer().notNull(),
    targetUrl: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("tracked_links_tenant_id_idx").on(table.tenantId),
    uniqueIndex("tracked_links_post_button_uq").on(table.postId, table.buttonIndex),
  ],
);

export const linkClicks = pgTable(
  "link_clicks",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    code: text()
      .notNull()
      .references(() => trackedLinks.code, { onDelete: "cascade" }),
    at: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    telegramUserId: bigint({ mode: "number" }),
  },
  (table) => [
    index("link_clicks_tenant_id_idx").on(table.tenantId),
    index("link_clicks_code_idx").on(table.code),
    index("link_clicks_tenant_at_idx").on(table.tenantId, table.at),
  ],
);

export const reportSubscriptions = pgTable(
  "report_subscriptions",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    kind: text().notNull(),
    enabled: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("report_subscriptions_tenant_id_idx").on(table.tenantId),
    uniqueIndex("report_subscriptions_tenant_user_kind_uq").on(
      table.tenantId,
      table.telegramUserId,
      table.kind,
    ),
  ],
);

export type AdvertiserRow = typeof advertisers.$inferSelect;
export type AdDealRow = typeof adDeals.$inferSelect;
export type FinanceEntryRow = typeof financeEntries.$inferSelect;
export type ChannelMemberSnapshotRow = typeof channelMemberSnapshots.$inferSelect;
export type PostStatsRow = typeof postStats.$inferSelect;
export type TrackedLinkRow = typeof trackedLinks.$inferSelect;
export type LinkClickRow = typeof linkClicks.$inferSelect;
export type ReportSubscriptionRow = typeof reportSubscriptions.$inferSelect;
