import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow();

export const mediaJobs = pgTable(
  "media_jobs",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    postId: uuid().notNull(),
    kind: text({ enum: ["watermark", "slideshow"] }).notNull(),
    status: text({
      enum: ["queued", "processing", "done", "failed", "skipped", "cancelled"],
    }).notNull(),
    mediaKey: text().notNull(),
    settingsHash: text(),
    errorCode: text(),
    attempts: integer().notNull().default(0),
    details: jsonb().$type<Record<string, unknown> | null>(),
    requestedBy: bigint({ mode: "number" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("media_jobs_post_kind_uq").on(table.postId, table.kind),
    index("media_jobs_tenant_idx").on(table.tenantId),
  ],
);

export const processedMedia = pgTable(
  "processed_media",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid().notNull(),
    postId: uuid().notNull(),
    kind: text({ enum: ["watermark", "slideshow"] }).notNull(),
    originalFileUniqueId: text().notNull(),
    settingsHash: text().notNull(),
    mediaType: text({ enum: ["photo", "video", "animation"] }).notNull(),
    processedFileId: text().notNull(),
    processedFileUniqueId: text().notNull(),
    width: integer().notNull(),
    height: integer().notNull(),
    durationSec: integer(),
    sizeBytes: integer(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("processed_media_item_uq").on(
      table.postId,
      table.kind,
      table.originalFileUniqueId,
      table.settingsHash,
    ),
    index("processed_media_tenant_idx").on(table.tenantId),
  ],
);

export type MediaJobRow = typeof mediaJobs.$inferSelect;
export type ProcessedMediaRow = typeof processedMedia.$inferSelect;
