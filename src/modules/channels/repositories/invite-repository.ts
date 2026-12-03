import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { MemberRole } from "../models/channel-kind.js";
import { channelInvites, type ChannelInviteRow } from "../schema.js";

export interface InsertInviteInput {
  readonly tenantId: string;
  readonly channelId: string | null;
  readonly botId: string;
  readonly role: MemberRole;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly maxUses: number;
  readonly createdBy: number;
}

/** Team invite links. Only the token hash is stored. */
export const inviteRepository = {
  async insertInvite(db: DbOrTx, input: InsertInviteInput): Promise<ChannelInviteRow> {
    const [row] = await db.insert(channelInvites).values(input).returning();
    if (!row) throw new Error("invite insert returned no row");
    return row;
  },

  /** No tenant filter: the hash itself is the lookup key from `/start join_<token>`. */
  async findByTokenHash(db: DbOrTx, tokenHash: string): Promise<ChannelInviteRow | null> {
    const [row] = await db
      .select()
      .from(channelInvites)
      .where(eq(channelInvites.tokenHash, tokenHash));
    return row ?? null;
  },

  /** Atomically uses one slot; `false` when the invite is used up, expired at `now` or revoked. */
  async consumeInvite(db: DbOrTx, id: string, now: Date): Promise<boolean> {
    const rows = await db
      .update(channelInvites)
      .set({ usedCount: sql`${channelInvites.usedCount} + 1` })
      .where(
        and(
          eq(channelInvites.id, id),
          sql`${channelInvites.usedCount} < ${channelInvites.maxUses}`,
          gt(channelInvites.expiresAt, now),
          isNull(channelInvites.revokedAt),
        ),
      )
      .returning({ id: channelInvites.id });
    return rows.length > 0;
  },

  /** Usable invites; `channelId: null` lists every invite of the tenant. */
  async listActiveInvites(
    db: DbOrTx,
    tenantId: string,
    channelId: string | null,
    now: Date,
  ): Promise<ChannelInviteRow[]> {
    const filters = [
      eq(channelInvites.tenantId, tenantId),
      isNull(channelInvites.revokedAt),
      gt(channelInvites.expiresAt, now),
      sql`${channelInvites.usedCount} < ${channelInvites.maxUses}`,
    ];
    if (channelId) filters.push(eq(channelInvites.channelId, channelId));
    return db
      .select()
      .from(channelInvites)
      .where(and(...filters))
      .orderBy(desc(channelInvites.createdAt));
  },

  async revokeInvite(db: DbOrTx, tenantId: string, id: string): Promise<boolean> {
    const rows = await db
      .update(channelInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(channelInvites.tenantId, tenantId),
          eq(channelInvites.id, id),
          isNull(channelInvites.revokedAt),
        ),
      )
      .returning({ id: channelInvites.id });
    return rows.length > 0;
  },
};
