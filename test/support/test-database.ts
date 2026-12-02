import { randomBytes } from "node:crypto";

import postgres from "postgres";

import {
  createDatabase,
  runMigrations,
  type DatabaseHandle,
} from "../../src/infrastructure/db/index.js";
import type { Logger } from "../../src/infrastructure/logger/index.js";
import { TEST_DATABASE_URL } from "../setup/services.js";

export interface TestDatabase {
  readonly url: string;
  readonly handle: DatabaseHandle;
  /** Closes the handle and drops the database. */
  drop(): Promise<void>;
}

/**
 * Creates a fresh `tg_autoposter_it_<8 hex>` database next to `TEST_DATABASE_URL`,
 * applies every migration and returns a handle to it.
 */
export async function createTestDatabase(logger: Logger): Promise<TestDatabase> {
  const name = `tg_autoposter_it_${randomBytes(4).toString("hex")}`;
  const admin = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.end({ timeout: 5 });
  }

  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  const handle = createDatabase({ url: url.toString(), logger, maxConnections: 5 });
  try {
    await runMigrations(handle.db, logger);
  } catch (error) {
    await handle.close();
    await dropDatabase(name);
    throw error;
  }

  return {
    url: url.toString(),
    handle,
    async drop() {
      await handle.close();
      await dropDatabase(name);
    },
  };
}

async function dropDatabase(name: string): Promise<void> {
  const admin = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
  } finally {
    await admin.end({ timeout: 5 });
  }
}
