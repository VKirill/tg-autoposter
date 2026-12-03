import { sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { PostOptions } from "../models/post-options.js";
import type { NoteRow, PostRow } from "../schema.js";

export interface InsertDraftGraphInput {
  readonly tenantId: string;
  readonly content: PostContentJson;
  readonly createdBy: number;
  readonly channelId: string | null;
  readonly options: PostOptions;
}

type JsonObject = Record<string, unknown>;

function objectOf(value: unknown): JsonObject {
  if (typeof value === "string") return JSON.parse(value) as JsonObject;
  if (value !== null && typeof value === "object") return value as JsonObject;
  throw new Error("draft insert returned no row");
}

function dateOf(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function nullableDateOf(value: unknown): Date | null {
  return value === null || value === undefined ? null : dateOf(value);
}

function nullableStringOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function noteOf(value: unknown): NoteRow {
  const row = objectOf(value);
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    number: Number(row.number),
    kind: row.kind as NoteRow["kind"],
    title: nullableStringOf(row.title),
    content: row.content as PostContentJson,
    source: row.source as NoteRow["source"],
    createdBy: Number(row.created_by),
    createdAt: dateOf(row.created_at),
    updatedAt: dateOf(row.updated_at),
  };
}

function postOf(value: unknown): PostRow {
  const row = objectOf(value);
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    number: Number(row.number),
    noteId: nullableStringOf(row.note_id),
    channelId: nullableStringOf(row.channel_id),
    kind: row.kind as PostRow["kind"],
    status: row.status as PostRow["status"],
    publishAt: nullableDateOf(row.publish_at),
    publishedAt: nullableDateOf(row.published_at),
    messageIds: Array.isArray(row.message_ids) ? row.message_ids.map(Number) : [],
    options: row.options as PostOptions,
    editorTelegramUserId: Number(row.editor_telegram_user_id),
    parentPostId: nullableStringOf(row.parent_post_id),
    lastErrorCode: nullableStringOf(row.last_error_code),
    lastErrorAt: nullableDateOf(row.last_error_at),
    pinnedAt: nullableDateOf(row.pinned_at),
    unpinnedAt: nullableDateOf(row.unpinned_at),
    deletedAt: nullableDateOf(row.deleted_at),
    deleteRemindedAt: nullableDateOf(row.delete_reminded_at),
    repeatSlotAt: nullableDateOf(row.repeat_slot_at),
    createdAt: dateOf(row.created_at),
    updatedAt: dateOf(row.updated_at),
  };
}

/** Creates a note, its draft post, both counters and the creation event in one round trip. */
export const draftRepository = {
  async insertDraftGraph(
    tx: DbOrTx,
    input: InsertDraftGraphInput,
  ): Promise<{ note: NoteRow; post: PostRow }> {
    const rows = await tx.execute<{ note: unknown; post: unknown }>(sql`
      WITH counters AS (
        INSERT INTO tenant_counters (tenant_id, kind, value)
        VALUES
          (${input.tenantId}::uuid, 'note', 1),
          (${input.tenantId}::uuid, 'post', 1)
        ON CONFLICT (tenant_id, kind)
        DO UPDATE SET value = tenant_counters.value + 1
        RETURNING kind, value
      ), new_note AS (
        INSERT INTO notes (tenant_id, number, kind, title, content, source, created_by)
        VALUES (
          ${input.tenantId}::uuid,
          (SELECT value FROM counters WHERE kind = 'note'),
          'draft',
          NULL,
          ${JSON.stringify(input.content)}::jsonb,
          'telegram',
          ${input.createdBy}::bigint
        )
        RETURNING *
      ), new_post AS (
        INSERT INTO posts (
          tenant_id, number, note_id, channel_id, kind, status, options, editor_telegram_user_id
        )
        VALUES (
          ${input.tenantId}::uuid,
          (SELECT value FROM counters WHERE kind = 'post'),
          (SELECT id FROM new_note),
          ${input.channelId}::uuid,
          'regular',
          'draft',
          ${JSON.stringify(input.options)}::jsonb,
          ${input.createdBy}::bigint
        )
        RETURNING *
      ), new_event AS (
        INSERT INTO post_events (post_id, tenant_id, type, actor, details)
        SELECT
          new_post.id,
          new_post.tenant_id,
          'created',
          ${input.createdBy}::bigint,
          jsonb_build_object('noteId', new_note.id)
        FROM new_post, new_note
        RETURNING post_id
      )
      SELECT row_to_json(new_note) AS note, row_to_json(new_post) AS post
      FROM new_note, new_post`);
    const row = rows[0];
    if (!row) throw new Error("draft insert returned no row");
    return { note: noteOf(row.note), post: postOf(row.post) };
  },
};
