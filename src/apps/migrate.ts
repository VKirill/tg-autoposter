import { createDatabase, runMigrations } from "../infrastructure/db/index.js";
import { bootstrapProcess } from "./bootstrap.js";

/** One-shot process: applies pending migrations and exits (non-zero on failure). */
async function main(): Promise<number> {
  const { config, logger } = bootstrapProcess("migrate");

  const database = createDatabase({ url: config.databaseUrl, logger, maxConnections: 1 });
  try {
    await database.ping(10_000);
    await runMigrations(database.db, logger);
    return 0;
  } catch (error) {
    logger.error({ err: error }, "migrate failed");
    return 1;
  } finally {
    await database
      .close()
      .catch((error: unknown) => logger.warn({ err: error }, "db close failed"));
  }
}

process.exitCode = await main();
