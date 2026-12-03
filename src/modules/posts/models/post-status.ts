export const POST_STATUSES = [
  "draft",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "cancelled",
  "deleted",
  "unknown",
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const POST_KINDS = ["regular", "ad"] as const;
export type PostKind = (typeof POST_KINDS)[number];

export const NOTE_KINDS = ["draft", "template", "creative", "imported"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const NOTE_SOURCES = ["telegram", "notion", "ai", "import"] as const;
export type NoteSource = (typeof NOTE_SOURCES)[number];

export const SLOT_PROFILES = ["regular", "ad"] as const;
export type SlotProfile = (typeof SLOT_PROFILES)[number];

export const POST_EVENT_TYPES = [
  "created",
  "channel_set",
  "content_edited",
  "scheduled",
  "rescheduled",
  "cancelled",
  "publish_started",
  "gate_blocked",
  "published",
  "failed",
  "unknown",
  "marked_published",
  "deleted",
  "pinned",
  "unpinned",
  "deleted_manually",
  "deleted_externally",
  "delete_reminder_sent",
  "delete_converted_to_reminder",
  "lifecycle_failed",
  "options_changed",
  "kind_changed",
  "repeat_child_created",
  "batch_shift",
  "batch_set_options",
  "batch_cancel",
] as const;
export type PostEventType = (typeof POST_EVENT_TYPES)[number];

/**
 * Allowed status changes. Drafts and never-published cancelled/failed posts
 * are hard-deleted instead of moving to `deleted`.
 */
const TRANSITIONS: Readonly<Record<PostStatus, readonly PostStatus[]>> = {
  draft: ["scheduled"],
  // `failed`: pre-flight checks of the publish job (rights, content) before any send.
  scheduled: ["scheduled", "publishing", "cancelled", "failed"],
  // `scheduled` again: a retryable Telegram error before any message was sent.
  publishing: ["published", "failed", "unknown", "scheduled"],
  failed: ["scheduled"],
  cancelled: ["scheduled"],
  // `published`: the editor confirms by hand; `scheduled`: publish again.
  unknown: ["published", "scheduled"],
  published: ["deleted"],
  deleted: [],
};

export function canTransition(from: PostStatus, to: PostStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
