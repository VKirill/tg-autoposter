import { and, eq, inArray, notInArray } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import { tenantUsers, tenants, type TenantRow } from "../schema.js";

export type TenantUserRoleValue = "owner" | "admin";

/** Tenants and their owner/admin users. Never logs; errors propagate. */
export const tenantRepository = {
  async insert(db: DbOrTx, input: { ownerTelegramUserId: number | null }): Promise<TenantRow> {
    const [row] = await db
      .insert(tenants)
      .values({ ownerTelegramUserId: input.ownerTelegramUserId })
      .returning();
    if (!row) throw new Error("tenant insert returned no row");
    return row;
  },

  async findById(db: DbOrTx, tenantId: string): Promise<TenantRow | null> {
    const [row] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return row ?? null;
  },

  async findByOwner(db: DbOrTx, telegramUserId: number): Promise<TenantRow | null> {
    const [row] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.ownerTelegramUserId, telegramUserId))
      .limit(1);
    return row ?? null;
  },

  async setStatus(db: DbOrTx, tenantId: string, status: "active" | "disabled"): Promise<void> {
    await db.update(tenants).set({ status }).where(eq(tenants.id, tenantId));
  },

  async setOwner(db: DbOrTx, tenantId: string, telegramUserId: number | null): Promise<void> {
    await db
      .update(tenants)
      .set({ ownerTelegramUserId: telegramUserId })
      .where(eq(tenants.id, tenantId));
  },

  async upsertUser(
    db: DbOrTx,
    tenantId: string,
    telegramUserId: number,
    role: TenantUserRoleValue,
  ): Promise<void> {
    await db
      .insert(tenantUsers)
      .values({ tenantId, telegramUserId, role })
      .onConflictDoUpdate({
        target: [tenantUsers.tenantId, tenantUsers.telegramUserId],
        set: { role },
      });
  },

  /** Removes every user of the tenant except `keep`; returns the number removed. */
  async removeUsersExcept(db: DbOrTx, tenantId: string, keep: readonly number[]): Promise<number> {
    const condition =
      keep.length > 0
        ? and(eq(tenantUsers.tenantId, tenantId), notInArray(tenantUsers.telegramUserId, [...keep]))
        : eq(tenantUsers.tenantId, tenantId);
    const removed = await db
      .delete(tenantUsers)
      .where(condition)
      .returning({ id: tenantUsers.telegramUserId });
    return removed.length;
  },

  async findUserRole(
    db: DbOrTx,
    tenantId: string,
    telegramUserId: number,
  ): Promise<TenantUserRoleValue | null> {
    const [row] = await db
      .select({ role: tenantUsers.role })
      .from(tenantUsers)
      .where(
        and(eq(tenantUsers.tenantId, tenantId), eq(tenantUsers.telegramUserId, telegramUserId)),
      )
      .limit(1);
    return row?.role ?? null;
  },

  /** Owner plus `owner`/`admin` users of the tenant, without duplicates. */
  async listAdminIds(db: DbOrTx, tenantId: string): Promise<number[]> {
    const tenant = await tenantRepository.findById(db, tenantId);
    const rows = await db
      .select({ id: tenantUsers.telegramUserId })
      .from(tenantUsers)
      .where(
        and(eq(tenantUsers.tenantId, tenantId), inArray(tenantUsers.role, ["owner", "admin"])),
      );
    const ids = new Set<number>(rows.map((row) => row.id));
    if (tenant?.ownerTelegramUserId) ids.add(tenant.ownerTelegramUserId);
    return [...ids];
  },
};
