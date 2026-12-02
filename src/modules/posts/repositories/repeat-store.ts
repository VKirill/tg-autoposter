import { and, count, eq } from "drizzle-orm";

import type { Database } from "../../../infrastructure/db/index.js";
import type { TenantDirectory } from "../../channels/index.js";
import type { PostOptions } from "../models/post-options.js";
import { posts, type PostRow } from "../schema.js";
import { postEventRepository } from "./post-event-repository.js";
import { postRepository } from "./post-repository.js";

/** Persistence for recurring posts; tests replace it with an in-memory store. */
export interface RepeatStore {
  loadPost(postId: string): Promise<PostRow | null>;
  findByNumber(tenantId: string, postNumber: number): Promise<PostRow | null>;
  countChildren(parentId: string): Promise<number>;
  /** Writes the options and an `options_changed` event; returns the new row. */
  saveOptions(post: PostRow, options: PostOptions, actor: number): Promise<PostRow | null>;
  /**
   * The child of `parent` for `slot`: creates it (status `scheduled`, due now)
   * or returns the one an earlier attempt created.
   */
  createChild(
    parent: PostRow,
    slot: Date,
    now: Date,
  ): Promise<{ child: PostRow; created: boolean }>;
}

async function childForSlot(db: Database, parentId: string, slot: Date): Promise<PostRow | null> {
  const [row] = await db
    .select()
    .from(posts)
    .where(and(eq(posts.parentPostId, parentId), eq(posts.repeatSlotAt, slot)));
  return row ?? null;
}

export function createRepeatStore(db: Database, directory: TenantDirectory): RepeatStore {
  return {
    loadPost: (postId) => postRepository.findPostByIdForJob(db, postId),

    findByNumber: (tenantId, postNumber) =>
      postRepository.findPostByNumber(db, tenantId, postNumber),

    async countChildren(parentId) {
      const [row] = await db
        .select({ value: count() })
        .from(posts)
        .where(eq(posts.parentPostId, parentId));
      return row?.value ?? 0;
    },

    async saveOptions(post, options, actor) {
      return db.transaction(async (tx) => {
        const row = await postRepository.updatePost(tx, post.tenantId, post.id, { options });
        await postEventRepository.insertEvent(tx, {
          postId: post.id,
          tenantId: post.tenantId,
          type: "options_changed",
          actor,
          details: { keys: "repeat" },
        });
        return row;
      });
    },

    async createChild(parent, slot, now) {
      const existing = await childForSlot(db, parent.id, slot);
      if (existing) return { child: existing, created: false };
      const inserted = await db.transaction(async (tx) => {
        const number = await directory.nextTenantNumber(tx, parent.tenantId, "post");
        const [row] = await tx
          .insert(posts)
          .values({
            tenantId: parent.tenantId,
            number,
            noteId: parent.noteId,
            channelId: parent.channelId,
            kind: parent.kind,
            status: "scheduled",
            publishAt: now,
            options: { ...parent.options, repeat: null },
            editorTelegramUserId: parent.editorTelegramUserId,
            parentPostId: parent.id,
            repeatSlotAt: slot,
          })
          .onConflictDoNothing({ target: [posts.parentPostId, posts.repeatSlotAt] })
          .returning();
        if (!row) return null;
        await postEventRepository.insertEvent(tx, {
          postId: parent.id,
          tenantId: parent.tenantId,
          type: "repeat_child_created",
          actor: null,
          details: { childPostId: row.id, slot: slot.toISOString() },
        });
        return row;
      });
      if (inserted) return { child: inserted, created: true };
      // A concurrent attempt won the unique index.
      const winner = await childForSlot(db, parent.id, slot);
      if (!winner) throw new Error("repeat child vanished after conflict");
      return { child: winner, created: false };
    },
  };
}
