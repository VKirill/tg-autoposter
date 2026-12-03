import { and, asc, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { PostEventType } from "../models/post-status.js";
import { postEvents, type PostEventDetails, type PostEventRow } from "../schema.js";

/** Post history. `details` holds ids, codes and times only, never content. */
export const postEventRepository = {
  async insertEvent(
    db: DbOrTx,
    input: {
      postId: string;
      tenantId: string;
      type: PostEventType;
      actor: number | null;
      details?: PostEventDetails;
    },
  ): Promise<void> {
    await db.insert(postEvents).values({ ...input, details: input.details ?? {} });
  },

  async listEvents(db: DbOrTx, tenantId: string, postId: string): Promise<PostEventRow[]> {
    return db
      .select()
      .from(postEvents)
      .where(and(eq(postEvents.tenantId, tenantId), eq(postEvents.postId, postId)))
      .orderBy(asc(postEvents.at));
  },
};
