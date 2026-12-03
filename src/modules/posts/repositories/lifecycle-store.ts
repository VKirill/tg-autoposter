import type { Database } from "../../../infrastructure/db/index.js";
import type { PostEventType } from "../models/post-status.js";
import type { PostEventDetails, PostRow } from "../schema.js";
import { postEventRepository } from "./post-event-repository.js";
import { postRepository } from "./post-repository.js";

/** A lifecycle state change; each one sets its column once. */
export type LifecycleChange =
  | { readonly kind: "pinned" }
  | { readonly kind: "unpinned" }
  | { readonly kind: "deleted"; readonly source: "job" | "manual" | "external" }
  | { readonly kind: "reminded" };

const EVENT_OF: Readonly<Record<string, PostEventType>> = {
  pinned: "pinned",
  unpinned: "unpinned",
  "deleted:job": "deleted",
  "deleted:manual": "deleted_manually",
  "deleted:external": "deleted_externally",
  reminded: "delete_reminder_sent",
};

function eventKey(change: LifecycleChange): string {
  return change.kind === "deleted" ? `deleted:${change.source}` : change.kind;
}

/** Whether the change still applies to the locked row (a re-run finds it done). */
function stillApplies(post: PostRow, change: LifecycleChange): boolean {
  switch (change.kind) {
    case "pinned":
      return post.pinnedAt === null;
    case "unpinned":
      return post.unpinnedAt === null;
    case "deleted":
      return post.deletedAt === null && post.status === "published";
    case "reminded":
      return post.deleteRemindedAt === null;
  }
}

/** Persistence the lifecycle jobs need; tests replace it with an in-memory store. */
export interface LifecycleStore {
  /** The post by id, without a tenant filter (jobs carry only the id). */
  load(postId: string): Promise<PostRow | null>;
  /**
   * Locks the post, applies the change if its column is still empty and writes
   * the event in the same transaction. Returns the new row, or null when the
   * change was already applied or the post is gone.
   */
  record(
    post: Pick<PostRow, "id" | "tenantId">,
    change: LifecycleChange,
    at: Date,
    actor?: number | null,
  ): Promise<PostRow | null>;
  /** An event without a state change (`lifecycle_failed`, `delete_converted_to_reminder`). */
  event(
    post: Pick<PostRow, "id" | "tenantId">,
    type: PostEventType,
    details?: PostEventDetails,
  ): Promise<void>;
}

export function createLifecycleStore(db: Database): LifecycleStore {
  return {
    async load(postId) {
      return postRepository.findPostByIdForJob(db, postId);
    },

    async record(post, change, at, actor = null) {
      return db.transaction(async (tx) => {
        const locked = await postRepository.lockForLifecycle(tx, post.tenantId, post.id);
        if (!locked || !stillApplies(locked, change)) return null;
        let row: PostRow | null;
        switch (change.kind) {
          case "pinned":
            row = await postRepository.markPinned(tx, post.tenantId, post.id, at);
            break;
          case "unpinned":
            row = await postRepository.markUnpinned(tx, post.tenantId, post.id, at);
            break;
          case "deleted":
            row = await postRepository.markDeleted(tx, post.tenantId, post.id, at, change.source);
            break;
          case "reminded":
            row = await postRepository.markDeleteReminded(tx, post.tenantId, post.id, at);
            break;
        }
        const type = EVENT_OF[eventKey(change)];
        if (row && type) {
          await postEventRepository.insertEvent(tx, {
            postId: post.id,
            tenantId: post.tenantId,
            type,
            actor,
          });
        }
        return row;
      });
    },

    async event(post, type, details) {
      await postEventRepository.insertEvent(db, {
        postId: post.id,
        tenantId: post.tenantId,
        type,
        actor: null,
        ...(details ? { details } : {}),
      });
    },
  };
}
