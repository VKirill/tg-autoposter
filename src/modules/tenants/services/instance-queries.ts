import { and, asc, count, countDistinct, desc, eq, gt } from "drizzle-orm";

import type { Database } from "../../../infrastructure/db/index.js";
import { bots, tenantUsers, tenants } from "../schema.js";

export interface AdminBotRow {
  readonly id: string;
  readonly tenantId: string;
  readonly username: string;
  readonly kind: "primary" | "managed" | "token";
  readonly status: "active" | "disabled" | "revoked" | "error";
  readonly tenantStatus: "active" | "disabled";
  readonly ownerTelegramUserId: number;
  readonly lastError: string | null;
  readonly lastErrorAt: Date | null;
  readonly createdAt: Date;
}

export interface TenantInstanceQueries {
  countTenants(): Promise<{ active: number; disabled: number }>;
  countBotsByStatus(): Promise<Record<AdminBotRow["status"], number>>;
  listBots(page: {
    offset: number;
    limit: number;
  }): Promise<{ items: AdminBotRow[]; total: number }>;
  getBot(botId: string): Promise<AdminBotRow | null>;
  listOwnerIdsAfter(after: number | null, limit: number): Promise<number[]>;
  countOwners(): Promise<number>;
  listTenantOwnerIds(tenantId: string): Promise<number[]>;
}

const BOT_STATUSES = ["active", "disabled", "revoked", "error"] as const;

type JoinedBotRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly username: string;
  readonly kind: AdminBotRow["kind"];
  readonly status: AdminBotRow["status"];
  readonly tenantStatus: AdminBotRow["tenantStatus"];
  readonly ownerTelegramUserId: number | null;
  readonly lastError: string | null;
  readonly lastErrorAt: Date | null;
  readonly createdAt: Date;
};

function adminRow(row: JoinedBotRow): AdminBotRow {
  return { ...row, ownerTelegramUserId: row.ownerTelegramUserId ?? 0 };
}

const joinedSelection = {
  id: bots.id,
  tenantId: bots.tenantId,
  username: bots.username,
  kind: bots.kind,
  status: bots.status,
  tenantStatus: tenants.status,
  ownerTelegramUserId: tenants.ownerTelegramUserId,
  lastError: bots.lastError,
  lastErrorAt: bots.lastErrorAt,
  createdAt: bots.createdAt,
} as const;

/** Instance-wide read-only queries over tenants and bots for the admin module. */
export function createTenantInstanceQueries(db: Database): TenantInstanceQueries {
  return {
    async countTenants() {
      const rows = await db
        .select({ status: tenants.status, count: count() })
        .from(tenants)
        .groupBy(tenants.status);
      return {
        active: rows.find((row) => row.status === "active")?.count ?? 0,
        disabled: rows.find((row) => row.status === "disabled")?.count ?? 0,
      };
    },

    async countBotsByStatus() {
      const rows = await db
        .select({ status: bots.status, count: count() })
        .from(bots)
        .groupBy(bots.status);
      return Object.fromEntries(
        BOT_STATUSES.map((status) => [
          status,
          rows.find((row) => row.status === status)?.count ?? 0,
        ]),
      ) as Record<AdminBotRow["status"], number>;
    },

    async listBots(page) {
      const [items, totalRows] = await Promise.all([
        db
          .select(joinedSelection)
          .from(bots)
          .innerJoin(tenants, eq(bots.tenantId, tenants.id))
          .orderBy(desc(bots.createdAt), asc(bots.id))
          .offset(page.offset)
          .limit(page.limit),
        db.select({ count: count() }).from(bots),
      ]);
      return { items: items.map(adminRow), total: totalRows[0]?.count ?? 0 };
    },

    async getBot(botId) {
      const [row] = await db
        .select(joinedSelection)
        .from(bots)
        .innerJoin(tenants, eq(bots.tenantId, tenants.id))
        .where(eq(bots.id, botId))
        .limit(1);
      return row ? adminRow(row) : null;
    },

    async listOwnerIdsAfter(after, limit) {
      const activeOwners = and(
        eq(tenantUsers.role, "owner"),
        eq(tenants.status, "active"),
        after === null ? undefined : gt(tenantUsers.telegramUserId, after),
      );
      const rows = await db
        .selectDistinct({ id: tenantUsers.telegramUserId })
        .from(tenantUsers)
        .innerJoin(tenants, eq(tenantUsers.tenantId, tenants.id))
        .where(activeOwners)
        .orderBy(asc(tenantUsers.telegramUserId))
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async countOwners() {
      const [row] = await db
        .select({ count: countDistinct(tenantUsers.telegramUserId) })
        .from(tenantUsers)
        .innerJoin(tenants, eq(tenantUsers.tenantId, tenants.id))
        .where(and(eq(tenantUsers.role, "owner"), eq(tenants.status, "active")));
      return row?.count ?? 0;
    },

    async listTenantOwnerIds(tenantId) {
      const rows = await db
        .select({ id: tenantUsers.telegramUserId })
        .from(tenantUsers)
        .where(and(eq(tenantUsers.tenantId, tenantId), eq(tenantUsers.role, "owner")))
        .orderBy(asc(tenantUsers.telegramUserId));
      const ids = new Set(rows.map((row) => row.id));
      const [tenant] = await db
        .select({ ownerId: tenants.ownerTelegramUserId })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (tenant?.ownerId) ids.add(tenant.ownerId);
      return [...ids].sort((a, b) => a - b);
    },
  };
}
