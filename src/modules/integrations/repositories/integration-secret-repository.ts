import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { DbOrTx } from "../../../infrastructure/db/index.js";
import {
  integrationSecrets,
  type IntegrationSecretKind,
  type IntegrationSecretRow,
} from "../schema.js";

export interface UpsertIntegrationSecretInput {
  readonly tenantId: string;
  readonly telegramUserId: number;
  readonly kind: IntegrationSecretKind;
  readonly encryptedValue: string;
}

/** Per-user integration secrets; every tenant-facing method filters by tenant. */
export const integrationSecretRepository = {
  async get(
    db: DbOrTx,
    tenantId: string,
    kind: IntegrationSecretKind,
    telegramUserId: number,
  ): Promise<IntegrationSecretRow | null> {
    const [row] = await db
      .select()
      .from(integrationSecrets)
      .where(
        and(
          eq(integrationSecrets.tenantId, tenantId),
          eq(integrationSecrets.kind, kind),
          eq(integrationSecrets.telegramUserId, telegramUserId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async upsert(db: DbOrTx, input: UpsertIntegrationSecretInput): Promise<IntegrationSecretRow> {
    const [row] = await db
      .insert(integrationSecrets)
      .values({ id: randomUUID(), ...input })
      .onConflictDoUpdate({
        target: [
          integrationSecrets.tenantId,
          integrationSecrets.telegramUserId,
          integrationSecrets.kind,
        ],
        set: { encryptedValue: input.encryptedValue, updatedAt: new Date() },
      })
      .returning();
    if (!row) throw new Error("integration secret upsert returned no row");
    return row;
  },

  async remove(
    db: DbOrTx,
    tenantId: string,
    kind: IntegrationSecretKind,
    telegramUserId: number,
  ): Promise<boolean> {
    const rows = await db
      .delete(integrationSecrets)
      .where(
        and(
          eq(integrationSecrets.tenantId, tenantId),
          eq(integrationSecrets.kind, kind),
          eq(integrationSecrets.telegramUserId, telegramUserId),
        ),
      )
      .returning({ id: integrationSecrets.id });
    return rows.length > 0;
  },
};
