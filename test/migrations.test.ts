import { randomBytes } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDatabase, runMigrations } from "../src/infrastructure/db/index.js";
import { TEST_DATABASE_URL, captureLogs } from "./setup/services.js";

/** Each run migrates its own empty database, then drops it. */
const databaseName = `tg_autoposter_it_${randomBytes(4).toString("hex")}`;
const admin = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });

function urlFor(database: string): string {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

describe("migrations", () => {
  beforeAll(async () => {
    await admin.unsafe(`create database ${databaseName}`);
  });

  afterAll(async () => {
    await admin.unsafe(`drop database if exists ${databaseName} with (force)`);
    await admin.end({ timeout: 5 });
  });

  it("apply on an empty database and are idempotent on a second run", async () => {
    const logger = captureLogs();
    const database = createDatabase({ url: urlFor(databaseName), logger, maxConnections: 1 });
    try {
      const first = await runMigrations(database.db, logger);
      expect(first.applied).toBeGreaterThanOrEqual(1);

      const second = await runMigrations(database.db, logger);
      expect(second.applied).toBe(0);

      const rows = await database.sql<{ count: number }[]>`
        select count(*)::int as count from drizzle.__drizzle_migrations`;
      expect(rows[0]?.count).toBe(first.applied);
    } finally {
      await database.close();
    }
  });
});
