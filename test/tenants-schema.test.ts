import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "../src/infrastructure/db/index.js";
import { bots, tenantCounters, tenantUsers, tenants } from "../src/modules/tenants/schema.js";
import { botRepository } from "../src/modules/tenants/repositories/bot-repository.js";
import { instanceSettingsRepository } from "../src/modules/tenants/repositories/instance-settings-repository.js";
import { tenantCounterRepository } from "../src/modules/tenants/repositories/tenant-counter-repository.js";
import { tenantRepository } from "../src/modules/tenants/repositories/tenant-repository.js";
import { createLogger } from "../src/infrastructure/logger/index.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";

let testDb: TestDatabase;
let db: Database;
let nextTelegramId = 7_000_000_000;

function telegramId(): number {
  nextTelegramId += 1;
  return nextTelegramId;
}

async function insertBot(tenantId: string, telegramBotId: number) {
  return botRepository.insert(db, {
    tenantId,
    telegramBotId,
    username: `bot_${telegramBotId}`,
    kind: "token",
    encryptedToken: "v1:test",
    botInfo: {
      id: telegramBotId,
      is_bot: true,
      first_name: "Test",
      username: `bot_${telegramBotId}`,
    } as never,
  });
}

function postgresCode(error: unknown): unknown {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

describe("tenants schema", () => {
  beforeAll(async () => {
    testDb = await createTestDatabase(createLogger({ level: "silent", version: "test" }));
    db = testDb.handle.db;
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it("creates bot columns and the bot_status enum", async () => {
    const columns = await testDb.handle.sql<{ column_name: string }[]>`
      select column_name from information_schema.columns where table_name = 'bots'`;
    const names = columns.map((row) => row.column_name);
    expect(names).toEqual(
      expect.arrayContaining([
        "encrypted_token",
        "telegram_bot_id",
        "webhook_secret_hash",
        "token_updated_at",
      ]),
    );

    const values = await testDb.handle.sql<{ value: string }[]>`
      select unnest(enum_range(null::bot_status))::text as value`;
    expect(values.map((row) => row.value)).toEqual(["active", "disabled", "revoked", "error"]);
  });

  it("filters bots by tenant and rejects a duplicate Telegram bot id", async () => {
    const owner = telegramId();
    const tenant = await tenantRepository.insert(db, { ownerTelegramUserId: owner });
    const other = await tenantRepository.insert(db, { ownerTelegramUserId: null });
    await tenantRepository.upsertUser(db, tenant.id, owner, "owner");
    const botTelegramId = telegramId();
    const bot = await insertBot(tenant.id, botTelegramId);

    expect(await botRepository.findByIdForTenant(db, tenant.id, bot.id)).not.toBeNull();
    expect(await botRepository.findByIdForTenant(db, other.id, bot.id)).toBeNull();
    expect(await tenantRepository.findUserRole(db, tenant.id, owner)).toBe("owner");

    const duplicate = await insertBot(other.id, botTelegramId).catch((error: unknown) => error);
    expect(postgresCode(duplicate)).toBe("23505");
  });

  it("counts per tenant and kind, also under concurrency", async () => {
    const t1 = await tenantRepository.insert(db, { ownerTelegramUserId: null });
    const t2 = await tenantRepository.insert(db, { ownerTelegramUserId: null });

    const posts = [
      await tenantCounterRepository.nextNumber(db, t1.id, "post"),
      await tenantCounterRepository.nextNumber(db, t1.id, "post"),
      await tenantCounterRepository.nextNumber(db, t1.id, "post"),
    ];
    expect(posts).toEqual([1, 2, 3]);
    expect(await tenantCounterRepository.nextNumber(db, t1.id, "note")).toBe(1);
    expect(await tenantCounterRepository.nextNumber(db, t2.id, "post")).toBe(1);

    const concurrent = await Promise.all(
      Array.from({ length: 10 }, () => tenantCounterRepository.nextNumber(db, t2.id, "ad")),
    );
    expect([...concurrent].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("setIfAbsent wins exactly once", async () => {
    const results = await Promise.all([
      instanceSettingsRepository.setIfAbsent(db, "race_key", "a"),
      instanceSettingsRepository.setIfAbsent(db, "race_key", "b"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await instanceSettingsRepository.get<string>(db, "race_key")).toMatch(/^[ab]$/);
  });

  it("removeUsersExcept keeps only the listed users", async () => {
    const tenant = await tenantRepository.insert(db, { ownerTelegramUserId: null });
    const [a, b, c] = [telegramId(), telegramId(), telegramId()];
    await tenantRepository.upsertUser(db, tenant.id, a, "owner");
    await tenantRepository.upsertUser(db, tenant.id, b, "admin");
    await tenantRepository.upsertUser(db, tenant.id, c, "admin");

    expect(await tenantRepository.removeUsersExcept(db, tenant.id, [a])).toBe(2);
    expect(await tenantRepository.findUserRole(db, tenant.id, a)).toBe("owner");
    expect(await tenantRepository.findUserRole(db, tenant.id, b)).toBeNull();
  });

  it("cascades users and counters, but refuses to delete a tenant with bots", async () => {
    const tenant = await tenantRepository.insert(db, { ownerTelegramUserId: null });
    await tenantRepository.upsertUser(db, tenant.id, telegramId(), "owner");
    await tenantCounterRepository.nextNumber(db, tenant.id, "post");

    await db.delete(tenants).where(eq(tenants.id, tenant.id));
    const [users] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tenantUsers)
      .where(eq(tenantUsers.tenantId, tenant.id));
    const [counters] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tenantCounters)
      .where(eq(tenantCounters.tenantId, tenant.id));
    expect(users?.n).toBe(0);
    expect(counters?.n).toBe(0);

    const withBot = await tenantRepository.insert(db, { ownerTelegramUserId: null });
    await insertBot(withBot.id, telegramId());
    const failure = await db
      .delete(tenants)
      .where(eq(tenants.id, withBot.id))
      .catch((error: unknown) => error);
    expect(postgresCode(failure)).toBe("23503");
    const [remaining] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(bots)
      .where(eq(bots.tenantId, withBot.id));
    expect(remaining?.n).toBe(1);
  });
});
