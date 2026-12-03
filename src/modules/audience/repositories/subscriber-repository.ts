import { and, asc, count, countDistinct, eq, gt, inArray, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import {
  subscribers,
  type AudienceSubscriberSource,
  type AudienceSubscriberStatus,
  type SubscriberRow,
} from "../schema.js";

export interface UpsertRequestedInput {
  readonly tenantId: string;
  readonly channelId: string;
  readonly telegramUserId: number;
  readonly userChatId: number | null;
  readonly inviteLinkName: string | null;
  readonly languageCode: string | null;
  readonly requestedAt: Date;
}

export interface MarkMemberInput {
  readonly tenantId: string;
  readonly channelId: string;
  readonly telegramUserId: number;
  readonly joinedAt: Date;
  readonly source?: AudienceSubscriberSource;
  readonly userChatId?: number | null;
  readonly inviteLinkName?: string | null;
  readonly languageCode?: string | null;
}

export interface MarkLeftInput {
  readonly tenantId: string;
  readonly channelId: string;
  readonly telegramUserId: number;
  readonly leftAt: Date;
}

export interface SubscriberStatusCounts {
  readonly requested: number;
  readonly member: number;
  readonly left: number;
  readonly declined: number;
  readonly reachable: number;
  readonly blocked: number;
}

const ZERO_COUNTS: SubscriberStatusCounts = {
  requested: 0,
  member: 0,
  left: 0,
  declined: 0,
  reachable: 0,
  blocked: 0,
};

export const subscriberRepository = {
  async upsertRequested(db: DbOrTx, input: UpsertRequestedInput): Promise<SubscriberRow> {
    const now = new Date();
    const [row] = await db
      .insert(subscribers)
      .values({
        tenantId: input.tenantId,
        channelId: input.channelId,
        telegramUserId: input.telegramUserId,
        userChatId: input.userChatId,
        inviteLinkName: input.inviteLinkName,
        languageCode: input.languageCode,
        requestedAt: input.requestedAt,
        status: "requested",
        source: "join_request",
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [subscribers.channelId, subscribers.telegramUserId],
        set: {
          status: sql<AudienceSubscriberStatus>`case
            when ${subscribers.status} = 'member'::audience_subscriber_status
              then 'member'::audience_subscriber_status
            else 'requested'::audience_subscriber_status
          end`,
          source: "join_request",
          userChatId: input.userChatId,
          inviteLinkName: input.inviteLinkName,
          languageCode: input.languageCode,
          requestedAt: input.requestedAt,
          leftAt: null,
          updatedAt: now,
        },
        setWhere: eq(subscribers.tenantId, input.tenantId),
      })
      .returning();
    if (!row) throw new Error("subscriber upsert returned no row");
    return row;
  },

  async markMember(db: DbOrTx, input: MarkMemberInput): Promise<SubscriberRow> {
    const now = new Date();
    const [row] = await db
      .insert(subscribers)
      .values({
        tenantId: input.tenantId,
        channelId: input.channelId,
        telegramUserId: input.telegramUserId,
        userChatId: input.userChatId ?? null,
        inviteLinkName: input.inviteLinkName ?? null,
        languageCode: input.languageCode ?? null,
        joinedAt: input.joinedAt,
        status: "member",
        source: input.source ?? "chat_member",
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [subscribers.channelId, subscribers.telegramUserId],
        set: {
          status: "member",
          joinedAt: input.joinedAt,
          leftAt: null,
          ...(input.userChatId !== undefined ? { userChatId: input.userChatId } : {}),
          ...(input.inviteLinkName !== undefined ? { inviteLinkName: input.inviteLinkName } : {}),
          ...(input.languageCode !== undefined ? { languageCode: input.languageCode } : {}),
          updatedAt: now,
        },
        setWhere: eq(subscribers.tenantId, input.tenantId),
      })
      .returning();
    if (!row) throw new Error("subscriber member upsert returned no row");
    return row;
  },

  async markLeft(db: DbOrTx, input: MarkLeftInput): Promise<SubscriberRow> {
    const now = new Date();
    const [row] = await db
      .insert(subscribers)
      .values({
        tenantId: input.tenantId,
        channelId: input.channelId,
        telegramUserId: input.telegramUserId,
        leftAt: input.leftAt,
        status: "left",
        source: "chat_member",
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [subscribers.channelId, subscribers.telegramUserId],
        set: { status: "left", leftAt: input.leftAt, updatedAt: now },
        setWhere: eq(subscribers.tenantId, input.tenantId),
      })
      .returning();
    if (!row) throw new Error("subscriber left upsert returned no row");
    return row;
  },

  async markReachable(
    db: DbOrTx,
    tenantId: string,
    botChannelIds: readonly string[],
    telegramUserId: number,
  ): Promise<number> {
    if (botChannelIds.length === 0) return 0;
    const now = new Date();
    const rows = await db
      .update(subscribers)
      .set({ reachable: true, blocked: false, lastDmAt: now, updatedAt: now })
      .where(
        and(
          eq(subscribers.tenantId, tenantId),
          inArray(subscribers.channelId, [...botChannelIds]),
          eq(subscribers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: subscribers.id });
    return rows.length;
  },

  async markBlocked(
    db: DbOrTx,
    tenantId: string,
    channelIds: readonly string[],
    telegramUserId: number,
    blocked: boolean,
  ): Promise<number> {
    if (channelIds.length === 0) return 0;
    const rows = await db
      .update(subscribers)
      .set({ blocked, updatedAt: new Date() })
      .where(
        and(
          eq(subscribers.tenantId, tenantId),
          inArray(subscribers.channelId, [...channelIds]),
          eq(subscribers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: subscribers.id });
    return rows.length;
  },

  async markUnreachable(
    db: DbOrTx,
    tenantId: string,
    channelIds: readonly string[],
    telegramUserId: number,
  ): Promise<number> {
    if (channelIds.length === 0) return 0;
    const rows = await db
      .update(subscribers)
      .set({ reachable: false, updatedAt: new Date() })
      .where(
        and(
          eq(subscribers.tenantId, tenantId),
          inArray(subscribers.channelId, [...channelIds]),
          eq(subscribers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: subscribers.id });
    return rows.length;
  },

  async markDmSucceeded(
    db: DbOrTx,
    tenantId: string,
    channelIds: readonly string[],
    telegramUserId: number,
  ): Promise<number> {
    if (channelIds.length === 0) return 0;
    const now = new Date();
    const rows = await db
      .update(subscribers)
      .set({ lastDmAt: now, updatedAt: now })
      .where(
        and(
          eq(subscribers.tenantId, tenantId),
          inArray(subscribers.channelId, [...channelIds]),
          eq(subscribers.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: subscribers.id });
    return rows.length;
  },

  async getById(db: DbOrTx, subscriberId: string): Promise<SubscriberRow | null> {
    const [row] = await db.select().from(subscribers).where(eq(subscribers.id, subscriberId));
    return row ?? null;
  },

  async countByStatus(
    db: DbOrTx,
    tenantId: string,
    channelId: string,
  ): Promise<SubscriberStatusCounts> {
    const [row] = await db
      .select({
        requested: count(sql`case when ${subscribers.status} = 'requested' then 1 end`),
        member: count(sql`case when ${subscribers.status} = 'member' then 1 end`),
        left: count(sql`case when ${subscribers.status} = 'left' then 1 end`),
        declined: count(sql`case when ${subscribers.status} = 'declined' then 1 end`),
        reachable: count(sql`case when ${subscribers.reachable} then 1 end`),
        blocked: count(sql`case when ${subscribers.blocked} then 1 end`),
      })
      .from(subscribers)
      .where(and(eq(subscribers.tenantId, tenantId), eq(subscribers.channelId, channelId)));
    return row ?? ZERO_COUNTS;
  },

  async listAudiencePage(
    db: DbOrTx,
    tenantId: string,
    channelIds: readonly string[],
    afterUserId: number,
    limit: number,
  ): Promise<number[]> {
    if (channelIds.length === 0 || limit <= 0) return [];
    const rows = await db
      .selectDistinct({ telegramUserId: subscribers.telegramUserId })
      .from(subscribers)
      .where(
        and(
          eq(subscribers.tenantId, tenantId),
          inArray(subscribers.channelId, [...channelIds]),
          eq(subscribers.reachable, true),
          eq(subscribers.blocked, false),
          gt(subscribers.telegramUserId, afterUserId),
        ),
      )
      .orderBy(asc(subscribers.telegramUserId))
      .limit(limit);
    return rows.map((row) => row.telegramUserId);
  },

  async countAudience(
    db: DbOrTx,
    tenantId: string,
    channelIds: readonly string[],
  ): Promise<number> {
    if (channelIds.length === 0) return 0;
    const [row] = await db
      .select({ value: countDistinct(subscribers.telegramUserId) })
      .from(subscribers)
      .where(
        and(
          eq(subscribers.tenantId, tenantId),
          inArray(subscribers.channelId, [...channelIds]),
          eq(subscribers.reachable, true),
          eq(subscribers.blocked, false),
        ),
      );
    return row?.value ?? 0;
  },
};
