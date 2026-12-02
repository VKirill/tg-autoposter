import { and, desc, eq, inArray } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { PostContentJson } from "../../posts/index.js";
import { broadcasts, type AudienceBroadcastStatus, type BroadcastRow } from "../schema.js";

export interface CreateBroadcastInput {
  readonly botId: string;
  readonly number: number;
  readonly channelIds: readonly string[];
  readonly content: PostContentJson;
  readonly sendAt?: Date | null;
  readonly createdBy: number;
}

export type BroadcastTransitionPatch = Partial<
  Pick<
    BroadcastRow,
    | "channelIds"
    | "content"
    | "sendAt"
    | "total"
    | "sent"
    | "failed"
    | "blocked"
    | "unreachable"
    | "cursorUserId"
    | "progressChatId"
    | "progressMessageId"
    | "startedAt"
    | "finishedAt"
  >
>;

export interface BroadcastProgressPatch {
  readonly cursorUserId: number;
  readonly sent: number;
  readonly failed: number;
  readonly blocked: number;
  readonly unreachable: number;
}

export const broadcastRepository = {
  async create(db: DbOrTx, tenantId: string, input: CreateBroadcastInput): Promise<BroadcastRow> {
    const [row] = await db
      .insert(broadcasts)
      .values({
        tenantId,
        botId: input.botId,
        number: input.number,
        channelIds: [...input.channelIds],
        content: input.content,
        sendAt: input.sendAt ?? null,
        createdBy: input.createdBy,
      })
      .returning();
    if (!row) throw new Error("broadcast insert returned no row");
    return row;
  },

  async getById(db: DbOrTx, id: string): Promise<BroadcastRow | null> {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id));
    return row ?? null;
  },

  async getByNumber(db: DbOrTx, tenantId: string, number: number): Promise<BroadcastRow | null> {
    const [row] = await db
      .select()
      .from(broadcasts)
      .where(and(eq(broadcasts.tenantId, tenantId), eq(broadcasts.number, number)));
    return row ?? null;
  },

  async listRecent(
    db: DbOrTx,
    tenantId: string,
    botId: string,
    limit: number,
    offset: number,
  ): Promise<BroadcastRow[]> {
    return db
      .select()
      .from(broadcasts)
      .where(and(eq(broadcasts.tenantId, tenantId), eq(broadcasts.botId, botId)))
      .orderBy(desc(broadcasts.number))
      .limit(limit)
      .offset(offset);
  },

  async transition(
    db: DbOrTx,
    tenantId: string,
    id: string,
    from: readonly AudienceBroadcastStatus[],
    to: AudienceBroadcastStatus,
    patch: BroadcastTransitionPatch = {},
  ): Promise<BroadcastRow | null> {
    if (from.length === 0) return null;
    const [row] = await db
      .update(broadcasts)
      .set({ ...patch, status: to, updatedAt: new Date() })
      .where(
        and(
          eq(broadcasts.tenantId, tenantId),
          eq(broadcasts.id, id),
          inArray(broadcasts.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  },

  async saveProgress(
    db: DbOrTx,
    id: string,
    patch: BroadcastProgressPatch,
  ): Promise<BroadcastRow | null> {
    const [row] = await db
      .update(broadcasts)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(broadcasts.id, id))
      .returning();
    return row ?? null;
  },

  async setProgressMessage(
    db: DbOrTx,
    id: string,
    progressChatId: number,
    progressMessageId: number,
  ): Promise<BroadcastRow | null> {
    const [row] = await db
      .update(broadcasts)
      .set({ progressChatId, progressMessageId, updatedAt: new Date() })
      .where(eq(broadcasts.id, id))
      .returning();
    return row ?? null;
  },

  async removeDraft(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(broadcasts)
      .where(
        and(
          eq(broadcasts.tenantId, tenantId),
          eq(broadcasts.id, id),
          eq(broadcasts.status, "draft"),
        ),
      )
      .returning({ id: broadcasts.id });
    return rows.length > 0;
  },
};
