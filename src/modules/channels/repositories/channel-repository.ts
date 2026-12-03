import { and, asc, eq, getTableColumns, gt, sql } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import type { ChannelKind, DeactivationReason } from "../models/channel-kind.js";
import type { BotRightsSnapshot } from "../models/channel-rights.js";
import type { ChannelSettings } from "../models/channel-settings.js";
import { channels, type ChannelRow } from "../schema.js";

export interface UpsertChannelInput {
  readonly tenantId: string;
  readonly botId: string;
  readonly number: number;
  readonly telegramChatId: number;
  readonly kind: ChannelKind;
  readonly title: string;
  readonly username: string | null;
  readonly timezone: string;
  readonly botRights: BotRightsSnapshot;
  readonly rightsCheckedAt: Date;
  readonly discussionChatId: number | null;
  readonly createdBy: number | null;
}

/** Channel queries. Every query on tenant data filters by `tenantId`, except the bot-scoped lookups. */
export const channelRepository = {
  /**
   * Inserts a channel or refreshes it by (`botId`, `telegramChatId`). `number` and
   * `timezone` are only set on insert; `inserted` tells which branch ran.
   */
  async insertOrUpdateByChat(
    db: DbOrTx,
    input: UpsertChannelInput,
  ): Promise<{ row: ChannelRow; inserted: boolean }> {
    const now = new Date();
    const [result] = await db
      .insert(channels)
      .values({ ...input, updatedAt: now })
      .onConflictDoUpdate({
        target: [channels.botId, channels.telegramChatId],
        set: {
          title: input.title,
          username: input.username,
          kind: input.kind,
          botRights: input.botRights,
          rightsCheckedAt: input.rightsCheckedAt,
          discussionChatId: input.discussionChatId,
          updatedAt: now,
        },
      })
      .returning({ ...getTableColumns(channels), inserted: sql<boolean>`(xmax = 0)` });
    if (!result) throw new Error("channel upsert returned no row");
    const { inserted, ...row } = result;
    return { row, inserted };
  },

  async findById(db: DbOrTx, tenantId: string, id: string): Promise<ChannelRow | null> {
    const [row] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.tenantId, tenantId), eq(channels.id, id)));
    return row ?? null;
  },

  /** Locks a channel row for a settings update inside the caller's transaction. */
  async findByIdForUpdate(db: DbOrTx, tenantId: string, id: string): Promise<ChannelRow | null> {
    const [row] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.tenantId, tenantId), eq(channels.id, id)))
      .for("update");
    return row ?? null;
  },

  async findByNumber(
    db: DbOrTx,
    tenantId: string,
    botId: string,
    number: number,
  ): Promise<ChannelRow | null> {
    const [row] = await db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.tenantId, tenantId),
          eq(channels.botId, botId),
          eq(channels.number, number),
        ),
      );
    return row ?? null;
  },

  /** No tenant filter: update handlers only know the bot, and the bot row carries the tenant. */
  async findByChat(db: DbOrTx, botId: string, telegramChatId: number): Promise<ChannelRow | null> {
    const [row] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.botId, botId), eq(channels.telegramChatId, telegramChatId)));
    return row ?? null;
  },

  async listByBot(
    db: DbOrTx,
    tenantId: string,
    botId: string,
    options: { activeOnly: boolean },
  ): Promise<ChannelRow[]> {
    const filters = [eq(channels.tenantId, tenantId), eq(channels.botId, botId)];
    if (options.activeOnly) filters.push(eq(channels.isActive, true));
    return db
      .select()
      .from(channels)
      .where(and(...filters))
      .orderBy(asc(channels.number));
  },

  /** Cross-tenant keyset page of active channels, for system jobs. */
  async listActivePage(db: DbOrTx, afterId: string | null, limit: number): Promise<ChannelRow[]> {
    const filters = [eq(channels.isActive, true)];
    if (afterId) filters.push(gt(channels.id, afterId));
    return db
      .select()
      .from(channels)
      .where(and(...filters))
      .orderBy(asc(channels.id))
      .limit(limit);
  },

  async updateRights(
    db: DbOrTx,
    id: string,
    rights: BotRightsSnapshot,
    checkedAt: Date,
  ): Promise<void> {
    await db
      .update(channels)
      .set({ botRights: rights, rightsCheckedAt: checkedAt, updatedAt: new Date() })
      .where(eq(channels.id, id));
  },

  async setActive(
    db: DbOrTx,
    tenantId: string,
    id: string,
    isActive: boolean,
    reason: DeactivationReason | null,
  ): Promise<void> {
    await db
      .update(channels)
      .set({ isActive, deactivatedReason: isActive ? null : reason, updatedAt: new Date() })
      .where(and(eq(channels.tenantId, tenantId), eq(channels.id, id)));
  },

  async setTimezone(db: DbOrTx, tenantId: string, id: string, timezone: string): Promise<void> {
    await db
      .update(channels)
      .set({ timezone, updatedAt: new Date() })
      .where(and(eq(channels.tenantId, tenantId), eq(channels.id, id)));
  },

  async setDiscussionChat(db: DbOrTx, id: string, chatId: number | null): Promise<void> {
    await db
      .update(channels)
      .set({ discussionChatId: chatId, updatedAt: new Date() })
      .where(eq(channels.id, id));
  },

  /** A group became a supergroup: the chat id changes, the row stays. */
  async migrateChatId(db: DbOrTx, id: string, newChatId: number, kind: ChannelKind): Promise<void> {
    await db
      .update(channels)
      .set({ telegramChatId: newChatId, kind, updatedAt: new Date() })
      .where(eq(channels.id, id));
  },

  /** Shallow-merges `patch` into `settings`. */
  async updateSettings(
    db: DbOrTx,
    tenantId: string,
    id: string,
    patch: Record<string, unknown>,
  ): Promise<void> {
    await db
      .update(channels)
      .set({
        settings: sql`${channels.settings} || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(and(eq(channels.tenantId, tenantId), eq(channels.id, id)));
  },

  /** Replaces the whole settings object after a locked read/merge in the service. */
  async replaceSettings(
    db: DbOrTx,
    tenantId: string,
    id: string,
    settings: ChannelSettings,
  ): Promise<void> {
    await db
      .update(channels)
      .set({ settings, updatedAt: new Date() })
      .where(and(eq(channels.tenantId, tenantId), eq(channels.id, id)));
  },
};
