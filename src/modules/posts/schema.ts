import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { PostContentJson } from "./models/post-content-json.js";
import type { PostOptions } from "./models/post-options.js";
import {
  NOTE_KINDS,
  NOTE_SOURCES,
  POST_EVENT_TYPES,
  POST_KINDS,
  POST_STATUSES,
  SLOT_PROFILES,
} from "./models/post-status.js";

/**
 * Tables of the posts module. `tenant_id` and `channel_id` are plain columns:
 * no foreign keys cross module boundaries.
 */
const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

export const notes = pgTable(
  "notes",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    number: integer().notNull(),
    kind: text({ enum: NOTE_KINDS }).notNull(),
    title: text(),
    content: jsonb().notNull().$type<PostContentJson>(),
    source: text({ enum: NOTE_SOURCES }).notNull(),
    createdBy: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("notes_tenant_number_uq").on(table.tenantId, table.number),
    index("notes_tenant_kind_idx").on(table.tenantId, table.kind, table.updatedAt),
  ],
);

export const posts = pgTable(
  "posts",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    number: integer().notNull(),
    noteId: uuid().references(() => notes.id, { onDelete: "set null" }),
    /** Null while a draft has no channel. */
    channelId: uuid(),
    kind: text({ enum: POST_KINDS }).notNull().default("regular"),
    status: text({ enum: POST_STATUSES }).notNull().default("draft"),
    publishAt: timestamp({ withTimezone: true, mode: "date" }),
    publishedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** Send order; `[0]` carries the caption and buttons. */
    messageIds: bigint({ mode: "number" }).array().notNull().default([]),
    options: jsonb().notNull().default({}).$type<PostOptions>(),
    editorTelegramUserId: bigint({ mode: "number" }).notNull(),
    /** Recurring series parent (Phase 5); no foreign key on purpose. */
    parentPostId: uuid(),
    lastErrorCode: text(),
    lastErrorAt: timestamp({ withTimezone: true, mode: "date" }),
    /** Lifecycle state (Phase 5): set once, so a re-run job never calls Telegram twice. */
    pinnedAt: timestamp({ withTimezone: true, mode: "date" }),
    unpinnedAt: timestamp({ withTimezone: true, mode: "date" }),
    deletedAt: timestamp({ withTimezone: true, mode: "date" }),
    deleteRemindedAt: timestamp({ withTimezone: true, mode: "date" }),
    /** Occurrence of a recurring parent this child was created for. */
    repeatSlotAt: timestamp({ withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("posts_tenant_number_uq").on(table.tenantId, table.number),
    uniqueIndex("posts_parent_repeat_slot_uq").on(table.parentPostId, table.repeatSlotAt),
    index("posts_tenant_status_publish_idx").on(table.tenantId, table.status, table.publishAt),
    index("posts_channel_publish_idx").on(table.channelId, table.publishAt),
    index("posts_note_idx").on(table.noteId),
    index("posts_parent_idx").on(table.parentPostId),
  ],
);

export const slots = pgTable(
  "slots",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    channelId: uuid().notNull(),
    /** 0 = Monday … 6 = Sunday. */
    weekday: smallint().notNull(),
    /** 0-1439 in the channel time zone. */
    minuteOfDay: smallint().notNull(),
    profile: text({ enum: SLOT_PROFILES }).notNull().default("regular"),
    createdAt: createdAt(),
  },
  (table) => [
    index("slots_tenant_id_idx").on(table.tenantId),
    uniqueIndex("slots_channel_time_uq").on(
      table.channelId,
      table.weekday,
      table.minuteOfDay,
      table.profile,
    ),
  ],
);

export type PostEventDetails = Record<string, string | number | boolean | null>;

export const postEvents = pgTable(
  "post_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    postId: uuid()
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    tenantId: uuid().notNull(),
    at: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    type: text({ enum: POST_EVENT_TYPES }).notNull(),
    /** Null = system. */
    actor: bigint({ mode: "number" }),
    /** Ids, codes and times only; never content. */
    details: jsonb().notNull().default({}).$type<PostEventDetails>(),
  },
  (table) => [
    index("post_events_tenant_id_idx").on(table.tenantId),
    index("post_events_post_at_idx").on(table.postId, table.at),
  ],
);

export type NoteRow = typeof notes.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type SlotRow = typeof slots.$inferSelect;
export type PostEventRow = typeof postEvents.$inferSelect;
