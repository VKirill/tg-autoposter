import {
  bigint,
  boolean,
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

import { CHANNEL_KINDS, DEACTIVATION_REASONS, MEMBER_ROLES } from "./models/channel-kind.js";
import type { BotRightsSnapshot } from "./models/channel-rights.js";
import type { ChannelSettings } from "./models/channel-settings.js";
import type { PermissionOverrides } from "./models/permissions.js";

/**
 * Tables of the channels module. `tenant_id` and `bot_id` are plain columns:
 * no foreign keys cross module boundaries. Column names come from Drizzle
 * `casing: "snake_case"`.
 */

const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

export const channels = pgTable(
  "channels",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    botId: uuid().notNull(),
    number: integer().notNull(),
    telegramChatId: bigint({ mode: "number" }).notNull(),
    kind: text({ enum: CHANNEL_KINDS }).notNull(),
    title: text().notNull(),
    username: text(),
    timezone: text().notNull(),
    isActive: boolean().notNull().default(true),
    deactivatedReason: text({ enum: DEACTIVATION_REASONS }),
    botRights: jsonb().notNull().$type<BotRightsSnapshot>(),
    rightsCheckedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    discussionChatId: bigint({ mode: "number" }),
    settings: jsonb().notNull().default({}).$type<ChannelSettings>(),
    createdBy: bigint({ mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("channels_tenant_id_idx").on(table.tenantId),
    uniqueIndex("channels_tenant_number_uq").on(table.tenantId, table.number),
    uniqueIndex("channels_bot_chat_uq").on(table.botId, table.telegramChatId),
    index("channels_active_idx").on(table.isActive, table.id),
  ],
);

export const channelMembers = pgTable(
  "channel_members",
  {
    id: uuid().primaryKey().defaultRandom(),
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    tenantId: uuid().notNull(),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    role: text({ enum: MEMBER_ROLES }).notNull(),
    permissions: jsonb().notNull().default({}).$type<PermissionOverrides>(),
    invitedBy: bigint({ mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("channel_members_tenant_id_idx").on(table.tenantId),
    index("channel_members_user_idx").on(table.tenantId, table.telegramUserId),
    uniqueIndex("channel_members_channel_user_uq").on(table.channelId, table.telegramUserId),
  ],
);

export const channelInvites = pgTable(
  "channel_invites",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    /** `null` = all channels of the bot. */
    channelId: uuid().references(() => channels.id, { onDelete: "cascade" }),
    botId: uuid().notNull(),
    role: text({ enum: MEMBER_ROLES }).notNull(),
    tokenHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    maxUses: integer().notNull().default(1),
    usedCount: integer().notNull().default(0),
    revokedAt: timestamp({ withTimezone: true, mode: "date" }),
    createdBy: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("channel_invites_tenant_id_idx").on(table.tenantId),
    uniqueIndex("channel_invites_token_hash_uq").on(table.tokenHash),
  ],
);

export const channelTopics = pgTable(
  "channel_topics",
  {
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    tenantId: uuid().notNull(),
    threadId: integer().notNull(),
    /** Unknown until a `forum_topic_created` / `forum_topic_edited` message arrives. */
    name: text(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.threadId] }),
    index("channel_topics_tenant_id_idx").on(table.tenantId),
  ],
);

export type ChannelRow = typeof channels.$inferSelect;
export type ChannelMemberRow = typeof channelMembers.$inferSelect;
export type ChannelInviteRow = typeof channelInvites.$inferSelect;
export type ChannelTopicRow = typeof channelTopics.$inferSelect;
