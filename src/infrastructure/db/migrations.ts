import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/postgres-js/migrator";

import type { Logger } from "../logger/index.js";
import type { Database } from "./client.js";

/** `drizzle/` at the project root, both from `src/` (tsx) and from `dist/` (build). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../../drizzle", import.meta.url));

interface PostgresErrorLike {
  readonly code?: unknown;
}

export async function runMigrations(
  db: Database,
  logger: Logger,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<{ durationMs: number; applied: number }> {
  const log = logger.child({ component: "migrations" });
  log.debug({ migrationsFolder }, "migrations starting");
  const started = performance.now();

  const before = await countApplied(db);
  try {
    await migrate(db, { migrationsFolder });
  } catch (error) {
    const code = (error as PostgresErrorLike).code;
    log.error(
      { err: error, code: typeof code === "string" ? code : undefined },
      "migrations failed",
    );
    throw error;
  }
  const after = await countApplied(db);

  const durationMs = Math.round(performance.now() - started);
  const applied = Math.max(0, after - before);
  log.info({ applied, total: after, durationMs }, "migrations applied");
  return { durationMs, applied };
}

/** Number of rows in drizzle's journal table; 0 when it does not exist yet. */
async function countApplied(db: Database): Promise<number> {
  // Two queries: Postgres resolves table names at parse time, even in an unused branch.
  const exists = await db.execute<{ present: boolean }>(
    "select to_regclass('drizzle.__drizzle_migrations') is not null as present",
  );
  if (!exists[0]?.present) return 0;
  const rows = await db.execute<{ count: number }>(
    "select count(*)::int as count from drizzle.__drizzle_migrations",
  );
  return Number(rows[0]?.count ?? 0);
}
