import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { PostContentJson } from "../posts/index.js";

export const audienceSubscriberStatus = pgEnum("audience_subscriber_status", [
  "requested",
  "member",
  "left",
  "declined",
]);
export const audienceSubscriberSource = pgEnum("audience_subscriber_source", [
  "join_request",
  "chat_member",
]);
export const audienceBroadcastStatus = pgEnum("audience_broadcast_status", [
  "draft",
  "scheduled",
  "sending",
  "done",
  "cancelled",
  "failed",
]);
export const audienceDeliveryStatus = pgEnum("audience_delivery_status", [
  "pending",
  "sent",
  "failed",
  "blocked",
  "unreachable",
]);

const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

export const joinSettings = pgTable(
  "join_settings",
  {
    channelId: uuid().primaryKey(),
    tenantId: uuid().notNull(),
    autoApprove: boolean().notNull().default(false),
    approveDelaySeconds: integer().notNull().default(0),
    welcomeEnabled: boolean().notNull().default(false),
    startButtonEnabled: boolean().notNull().default(true),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("join_settings_tenant_id_idx").on(table.tenantId),
    check(
      "join_settings_approve_delay_seconds_check",
      sql`${table.approveDelaySeconds} >= 0 and ${table.approveDelaySeconds} <= 86400`,
    ),
  ],
);

export const welcomeMessages = pgTable(
  "welcome_messages",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    channelId: uuid()
      .notNull()
      .references(() => joinSettings.channelId, { onDelete: "cascade" }),
    position: integer().notNull(),
    content: jsonb().notNull().$type<PostContentJson>(),
    delaySeconds: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("welcome_messages_channel_position_uq").on(table.channelId, table.position),
    index("welcome_messages_tenant_id_idx").on(table.tenantId),
    check("welcome_messages_position_check", sql`${table.position} between 1 and 5`),
    check(
      "welcome_messages_delay_seconds_check",
      sql`${table.delaySeconds} >= 0 and ${table.delaySeconds} <= 180`,
    ),
  ],
);

export const subscribers = pgTable(
  "subscribers",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    channelId: uuid().notNull(),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    userChatId: bigint({ mode: "number" }),
    status: audienceSubscriberStatus().notNull(),
    source: audienceSubscriberSource().notNull(),
    inviteLinkName: text(),
    languageCode: text(),
    requestedAt: timestamp({ withTimezone: true, mode: "date" }),
    joinedAt: timestamp({ withTimezone: true, mode: "date" }),
    leftAt: timestamp({ withTimezone: true, mode: "date" }),
    reachable: boolean().notNull().default(false),
    blocked: boolean().notNull().default(false),
    lastDmAt: timestamp({ withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("subscribers_channel_user_uq").on(table.channelId, table.telegramUserId),
    index("subscribers_tenant_id_idx").on(table.tenantId),
    index("subscribers_channel_status_idx").on(table.channelId, table.status),
    index("subscribers_tenant_user_idx").on(table.tenantId, table.telegramUserId),
  ],
);

export const broadcasts = pgTable(
  "broadcasts",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    botId: uuid().notNull(),
    number: integer().notNull(),
    channelIds: uuid().array().notNull(),
    content: jsonb().notNull().$type<PostContentJson>(),
    sendAt: timestamp({ withTimezone: true, mode: "date" }),
    status: audienceBroadcastStatus().notNull().default("draft"),
    total: integer().notNull().default(0),
    sent: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    blocked: integer().notNull().default(0),
    unreachable: integer().notNull().default(0),
    cursorUserId: bigint({ mode: "number" }).notNull().default(0),
    progressChatId: bigint({ mode: "number" }),
    progressMessageId: integer(),
    createdBy: bigint({ mode: "number" }).notNull(),
    startedAt: timestamp({ withTimezone: true, mode: "date" }),
    finishedAt: timestamp({ withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("broadcasts_tenant_number_uq").on(table.tenantId, table.number),
    index("broadcasts_tenant_status_idx").on(table.tenantId, table.status),
  ],
);

export const broadcastDeliveries = pgTable(
  "broadcast_deliveries",
  {
    broadcastId: uuid()
      .notNull()
      .references(() => broadcasts.id, { onDelete: "cascade" }),
    tenantId: uuid().notNull(),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    status: audienceDeliveryStatus().notNull().default("pending"),
    errorCode: text(),
    at: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.broadcastId, table.telegramUserId] }),
    index("broadcast_deliveries_tenant_id_idx").on(table.tenantId),
  ],
);

export type JoinSettingsRow = typeof joinSettings.$inferSelect;
export type WelcomeMessageRow = typeof welcomeMessages.$inferSelect;
export type SubscriberRow = typeof subscribers.$inferSelect;
export type BroadcastRow = typeof broadcasts.$inferSelect;
export type BroadcastDeliveryRow = typeof broadcastDeliveries.$inferSelect;
export type AudienceSubscriberStatus = (typeof audienceSubscriberStatus.enumValues)[number];
export type AudienceSubscriberSource = (typeof audienceSubscriberSource.enumValues)[number];
export type AudienceBroadcastStatus = (typeof audienceBroadcastStatus.enumValues)[number];
export type AudienceDeliveryStatus = (typeof audienceDeliveryStatus.enumValues)[number];
