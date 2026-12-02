import type { BotFullInfo } from "grammy/types";
import {
  bigint,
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

/**
 * Tables of the tenants module. Column names come from Drizzle
 * `casing: "snake_case"`, so builders are called without names.
 */
export const tenantStatus = pgEnum("tenant_status", ["active", "disabled"]);
export const tenantUserRole = pgEnum("tenant_user_role", ["owner", "admin"]);
export const botKind = pgEnum("bot_kind", ["primary", "managed", "token"]);
export const botStatus = pgEnum("bot_status", ["active", "disabled", "revoked", "error"]);

const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

export const tenants = pgTable(
  "tenants",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerTelegramUserId: bigint({ mode: "number" }),
    status: tenantStatus().notNull().default("active"),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("tenants_owner_telegram_user_id_uq").on(table.ownerTelegramUserId)],
);

export const tenantUsers = pgTable(
  "tenant_users",
  {
    tenantId: uuid()
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    telegramUserId: bigint({ mode: "number" }).notNull(),
    role: tenantUserRole().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.telegramUserId] }),
    index("tenant_users_telegram_user_id_idx").on(table.telegramUserId),
  ],
);

export const bots = pgTable(
  "bots",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid()
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    telegramBotId: bigint({ mode: "number" }).notNull(),
    username: text().notNull(),
    kind: botKind().notNull(),
    status: botStatus().notNull().default("active"),
    /** `v1.<keyId>.<iv>.<tag>.<ciphertext>`; never selected into logs. */
    encryptedToken: text().notNull(),
    tokenUpdatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    /** sha256 hex of the webhook secret; null in polling mode. */
    webhookSecretHash: text(),
    /** The `PUBLIC_BASE_URL` the webhook was registered with (never the secret). */
    webhookUrlSet: text(),
    botInfo: jsonb().notNull().$type<BotFullInfo>(),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("bots_telegram_bot_id_uq").on(table.telegramBotId),
    index("bots_tenant_id_idx").on(table.tenantId),
    index("bots_status_idx").on(table.status),
  ],
);

export const telegramUsers = pgTable("telegram_users", {
  telegramUserId: bigint({ mode: "number" }).primaryKey(),
  firstName: text().notNull(),
  username: text(),
  languageCode: text(),
  /** Language chosen with /lang; null means "follow Telegram". */
  language: text().$type<"ru" | "en">(),
  lastSeenAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  createdAt: createdAt(),
});

export const instanceSettings = pgTable("instance_settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const tenantCounters = pgTable(
  "tenant_counters",
  {
    tenantId: uuid()
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    value: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.kind] })],
);

export type TenantRow = typeof tenants.$inferSelect;
export type TenantUserRow = typeof tenantUsers.$inferSelect;
export type BotRow = typeof bots.$inferSelect;
export type NewBotRow = typeof bots.$inferInsert;
export type TelegramUserRow = typeof telegramUsers.$inferSelect;
export type InstanceSettingRow = typeof instanceSettings.$inferSelect;
export type BotStatusValue = (typeof botStatus.enumValues)[number];
export type BotKindValue = (typeof botKind.enumValues)[number];

/** Keys of `instance_settings`. */
export const INSTANCE_SETTING_KEYS = {
  instanceTenantId: "instance_tenant_id",
  instanceOwnerTelegramUserId: "instance_owner_telegram_user_id",
  primaryBotId: "primary_bot_id",
} as const;
