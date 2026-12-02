import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  TEMPLATE_PROFILES,
  type HiddenContentValue,
  type PostDefaultsValue,
  type SignatureValue,
  type StoredKeyboard,
  type TemplateButtonRow,
  type WatermarkValue,
} from "./models/template-values.js";

/**
 * Tables of the templates module. `post_id`, `channel_id` and `tenant_id` are
 * plain columns: no foreign keys cross module boundaries. Postgres arrays are
 * 1-based, so `counts[1]` is the counter of emoji index 0.
 */
const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const telegramId = () => bigint({ mode: "number" }).notNull();

export const templateProfile = pgEnum("template_profile", TEMPLATE_PROFILES);

export const channelTemplates = pgTable(
  "channel_templates",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    channelId: uuid().notNull(),
    profile: templateProfile().notNull(),
    signature: jsonb().$type<SignatureValue | null>(),
    buttons: jsonb().notNull().default([]).$type<TemplateButtonRow[]>(),
    commentsButton: boolean().notNull().default(false),
    reactions: text().array().notNull().default([]),
    trackClicks: boolean().notNull().default(false),
    watermark: jsonb().$type<WatermarkValue | null>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("channel_templates_channel_profile_uq").on(table.channelId, table.profile),
    index("channel_templates_tenant_idx").on(table.tenantId),
  ],
);

export const postDefaults = pgTable(
  "post_defaults",
  {
    channelId: uuid().notNull(),
    tenantId: uuid().notNull(),
    profile: templateProfile().notNull(),
    options: jsonb().notNull().default({}).$type<PostDefaultsValue>(),
    templateEnabled: boolean().notNull().default(true),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.profile] }),
    index("post_defaults_tenant_idx").on(table.tenantId),
  ],
);

/** The keyboard of a published post, so reaction counters can redraw it. */
export const postKeyboards = pgTable(
  "post_keyboards",
  {
    postId: uuid().primaryKey(),
    tenantId: uuid().notNull(),
    chatId: telegramId(),
    messageId: telegramId(),
    rows: jsonb().notNull().$type<StoredKeyboard>(),
    updatedAt: updatedAt(),
  },
  (table) => [index("post_keyboards_tenant_idx").on(table.tenantId)],
);

export const reactionVotes = pgTable(
  "reaction_votes",
  {
    postId: uuid().notNull(),
    tenantId: uuid().notNull(),
    telegramUserId: telegramId(),
    emojiIndex: smallint().notNull(),
    at: createdAt(),
  },
  (table) => [
    uniqueIndex("reaction_votes_post_user_uq").on(table.postId, table.telegramUserId),
    index("reaction_votes_tenant_idx").on(table.tenantId),
  ],
);

export const reactionCounters = pgTable(
  "reaction_counters",
  {
    postId: uuid().primaryKey(),
    tenantId: uuid().notNull(),
    /** Emojis of the template when the post was published. */
    emojis: text().array().notNull(),
    counts: integer().array().notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [index("reaction_counters_tenant_idx").on(table.tenantId)],
);

export const hiddenTexts = pgTable(
  "hidden_texts",
  {
    postId: uuid().primaryKey(),
    tenantId: uuid().notNull(),
    buttonText: text().notNull(),
    content: jsonb().notNull().$type<HiddenContentValue>(),
    revealCount: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("hidden_texts_tenant_idx").on(table.tenantId)],
);

export const hiddenReveals = pgTable(
  "hidden_reveals",
  {
    postId: uuid().notNull(),
    tenantId: uuid().notNull(),
    telegramUserId: telegramId(),
    at: createdAt(),
  },
  (table) => [
    uniqueIndex("hidden_reveals_post_user_uq").on(table.postId, table.telegramUserId),
    index("hidden_reveals_tenant_idx").on(table.tenantId),
  ],
);

export const quizzes = pgTable(
  "quizzes",
  {
    postId: uuid().primaryKey(),
    tenantId: uuid().notNull(),
    question: text(),
    options: text().array().notNull(),
    correctIndex: smallint().notNull(),
    explanation: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("quizzes_tenant_idx").on(table.tenantId)],
);

export const quizAnswers = pgTable(
  "quiz_answers",
  {
    postId: uuid().notNull(),
    tenantId: uuid().notNull(),
    telegramUserId: telegramId(),
    optionIndex: smallint().notNull(),
    at: createdAt(),
  },
  (table) => [
    uniqueIndex("quiz_answers_post_user_uq").on(table.postId, table.telegramUserId),
    index("quiz_answers_post_option_idx").on(table.postId, table.optionIndex),
    index("quiz_answers_tenant_idx").on(table.tenantId),
  ],
);

export type ChannelTemplateRow = typeof channelTemplates.$inferSelect;
export type PostDefaultsRow = typeof postDefaults.$inferSelect;
export type PostKeyboardRow = typeof postKeyboards.$inferSelect;
export type ReactionCounterRow = typeof reactionCounters.$inferSelect;
export type HiddenTextRow = typeof hiddenTexts.$inferSelect;
export type QuizRow = typeof quizzes.$inferSelect;
