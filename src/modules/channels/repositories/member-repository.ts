import { and, asc, count, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { MemberRole } from "../models/channel-kind.js";
import { channelMembers, channels, type ChannelMemberRow, type ChannelRow } from "../schema.js";
import type { PermissionOverrides } from "../models/permissions.js";

export interface UpsertMemberInput {
  readonly channelId: string;
  readonly tenantId: string;
  readonly telegramUserId: number;
  readonly role: MemberRole;
  readonly invitedBy: number | null;
}

/** Channel team queries; all filter by `tenantId`. */
export const memberRepository = {
  /** Adds a member or changes the role; a role change resets permission overrides. */
  async upsertMember(db: DbOrTx, input: UpsertMemberInput): Promise<ChannelMemberRow> {
    const now = new Date();
    const [row] = await db
      .insert(channelMembers)
      .values({ ...input, updatedAt: now })
      .onConflictDoUpdate({
        target: [channelMembers.channelId, channelMembers.telegramUserId],
        set: { role: input.role, permissions: {}, updatedAt: now },
      })
      .returning();
    if (!row) throw new Error("member upsert returned no row");
    return row;
  },

  async findMember(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    telegramUserId: number,
  ): Promise<ChannelMemberRow | null> {
    const [row] = await db
      .select()
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.tenantId, tenantId),
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.telegramUserId, telegramUserId),
        ),
      );
    return row ?? null;
  },

  async listMembers(db: DbOrTx, tenantId: string, channelId: string): Promise<ChannelMemberRow[]> {
    return db
      .select()
      .from(channelMembers)
      .where(and(eq(channelMembers.tenantId, tenantId), eq(channelMembers.channelId, channelId)))
      .orderBy(asc(channelMembers.createdAt));
  },

  /** The user's memberships in active channels of one bot. */
  async listMembershipsOfUser(
    db: DbOrTx,
    tenantId: string,
    botId: string,
    telegramUserId: number,
  ): Promise<{ member: ChannelMemberRow; channel: ChannelRow }[]> {
    return db
      .select({ member: channelMembers, channel: channels })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      .where(
        and(
          eq(channelMembers.tenantId, tenantId),
          eq(channelMembers.telegramUserId, telegramUserId),
          eq(channels.botId, botId),
          eq(channels.isActive, true),
        ),
      )
      .orderBy(asc(channels.number));
  },

  async setRole(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    telegramUserId: number,
    role: MemberRole,
  ): Promise<boolean> {
    const rows = await db
      .update(channelMembers)
      .set({ role, permissions: {}, updatedAt: new Date() })
      .where(
        and(
          eq(channelMembers.tenantId, tenantId),
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: channelMembers.id });
    return rows.length > 0;
  },

  async setPermissions(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    telegramUserId: number,
    overrides: PermissionOverrides,
  ): Promise<boolean> {
    const rows = await db
      .update(channelMembers)
      .set({ permissions: overrides, updatedAt: new Date() })
      .where(
        and(
          eq(channelMembers.tenantId, tenantId),
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: channelMembers.id });
    return rows.length > 0;
  },

  async removeMember(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
    telegramUserId: number,
  ): Promise<boolean> {
    const rows = await db
      .delete(channelMembers)
      .where(
        and(
          eq(channelMembers.tenantId, tenantId),
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: channelMembers.id });
    return rows.length > 0;
  },

  async countMembers(db: DbOrTx, tenantId: string, channelId: string): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(channelMembers)
      .where(and(eq(channelMembers.tenantId, tenantId), eq(channelMembers.channelId, channelId)));
    return row?.value ?? 0;
  },
};
