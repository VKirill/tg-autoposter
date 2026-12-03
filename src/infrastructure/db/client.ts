import { drizzle } from "drizzle-orm/postgres-js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { withTimeout } from "../../shared/index.js";
import type { Logger } from "../logger/index.js";
import * as schema from "./schema.js";

export type Schema = typeof schema;
export type Database = PostgresJsDatabase<Schema>;
/** The transaction handle passed to `db.transaction(async (tx) => …)`. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Repositories accept either the pool-backed database or an open transaction. */
export type DbOrTx = Database | Transaction;

export interface DatabaseOptions {
  readonly url: string;
  readonly logger: Logger;
  readonly maxConnections?: number;
  readonly idleTimeoutSeconds?: number;
  readonly connectTimeoutSeconds?: number;
}

export interface DatabaseHandle {
  readonly db: Database;
  readonly sql: postgres.Sql;
  /** Runs `select 1`; rejects on error or after `timeoutMs`. */
  ping(timeoutMs?: number): Promise<void>;
  close(timeoutSeconds?: number): Promise<void>;
}

/** Host, port and database name only; credentials and query params never leave this function. */
export function describeDatabaseUrl(url: string): { host: string; port: string; database: string } {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port || "5432",
    database: decodeURIComponent(parsed.pathname.replace(/^\//, "")),
  };
}

export function createDatabase(options: DatabaseOptions): DatabaseHandle {
  const logger = options.logger.child({ component: "db" });
  const target = describeDatabaseUrl(options.url);
  const settings = {
    max: options.maxConnections ?? 10,
    idle_timeout: options.idleTimeoutSeconds ?? 20,
    connect_timeout: options.connectTimeoutSeconds ?? 10,
  };

  const sql = postgres(options.url, {
    ...settings,
    onnotice: (notice) => logger.debug({ code: notice.code }, "postgres notice"),
    connection: { application_name: "tg-autoposter" },
  });
  const db = drizzle({ client: sql, schema, casing: "snake_case" });

  logger.debug({ ...target, ...settings }, "db pool configured");

  let connectedLogged = false;

  return {
    db,
    sql,
    async ping(timeoutMs = 2_000) {
      const started = performance.now();
      await withTimeout(sql`select 1`.execute(), timeoutMs, "postgres ping");
      const durationMs = Math.round(performance.now() - started);
      if (!connectedLogged) {
        connectedLogged = true;
        logger.info({ host: target.host, database: target.database, durationMs }, "db connected");
      } else {
        logger.debug({ durationMs }, "db ping ok");
      }
    },
    async close(timeoutSeconds = 5) {
      logger.debug("db closing");
      await sql.end({ timeout: timeoutSeconds });
      logger.info("db closed");
    },
  };
}
