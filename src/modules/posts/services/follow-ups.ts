import type { PostRow } from "../schema.js";

/**
 * Hooks around publishing that Phase 5 fills in (pin, unpin, auto-delete).
 * Both run after the database change has committed.
 */
export interface PostFollowUps {
  afterPublish(post: PostRow): Promise<void>;
  afterUnschedule(post: PostRow): Promise<void>;
}

export const noopFollowUps: PostFollowUps = {
  afterPublish: () => Promise.resolve(),
  afterUnschedule: () => Promise.resolve(),
};
