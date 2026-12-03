import { onTestFailed } from "vitest";
import postgres from "postgres";
import { Redis } from "ioredis";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConfig, type AppConfig } from "../../src/infrastructure/config/index.js";
import { createDatabase, runMigrations } from "../../src/infrastructure/db/index.js";
import { createLogger, type Logger } from "../../src/infrastructure/logger/index.js";

/**
 * Integration tests use real Postgres and Redis: locally from
 * `docker/compose.dev.yml`, in CI from service containers.
 */
export const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://tg_autoposter:tg_autoposter@127.0.0.1:5433/tg_autoposter";
/** Test-only key; never used outside tests and CI. */
export const TEST_ENCRYPTION_KEY =
  process.env.ENCRYPTION_KEY ?? "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
export const TEST_REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6380";
/** The worker creates `MEDIA_DIR` at start; tests keep it out of `/data`. */
export const TEST_MEDIA_DIR = join(tmpdir(), "tg-autoposter-test-media");

/** A port nothing listens on, to simulate an unreachable dependency. */
export const UNREACHABLE_REDIS_URL = "redis://127.0.0.1:1";

const HINT =
  "Start them with `docker compose -f docker/compose.dev.yml up -d` or set DATABASE_URL and REDIS_URL.";

/** Vitest global setup: fail fast with a clear message when services are down. */
export default async function checkServices(): Promise<void> {
  const sql = postgres(TEST_DATABASE_URL, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    await sql`select 1`;
  } catch (error) {
    throw new Error(
      `Integration tests need Postgres at ${redactCredentials(TEST_DATABASE_URL)}: ${errorText(error)}. ${HINT}`,
      { cause: error },
    );
  } finally {
    await sql.end({ timeout: 1 });
  }

  // Tests on the shared database (health, shutdown) need the tables too.
  const silent = createLogger({ level: "silent", version: "test" });
  const shared = createDatabase({ url: TEST_DATABASE_URL, logger: silent, maxConnections: 1 });
  try {
    await runMigrations(shared.db, silent);
  } finally {
    await shared.close();
  }

  const redis = new Redis(TEST_REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 5_000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  try {
    await redis.connect();
    await redis.ping();
  } catch (error) {
    throw new Error(
      `Integration tests need Redis at ${redactCredentials(TEST_REDIS_URL)}: ${errorText(error)}. ${HINT}`,
      { cause: error },
    );
  } finally {
    redis.disconnect();
  }
}

/** Config for an app under test: random free HTTP port, short shutdown timeout. */
export function testConfig(overrides: NodeJS.ProcessEnv = {}): AppConfig {
  const config = parseConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "debug",
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    HTTP_HOST: "127.0.0.1",
    APP_VERSION: "integration-test",
    SHUTDOWN_TIMEOUT_MS: "5000",
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    MEDIA_DIR: TEST_MEDIA_DIR,
    WEBHOOK_UPDATE_PROCESSING: "inline",
    ...overrides,
  });
  return { ...config, httpPort: 0 };
}

export type CapturedLogs = Logger & { readonly capturedLines: readonly string[] };

/**
 * Logger that keeps lines in memory and prints them only when the current test
 * fails, so passing runs stay quiet. `LOG_LEVEL=debug` (or trace) also streams them live.
 */
export function captureLogs(sink?: string[]): CapturedLogs {
  const lines = sink ?? [];
  const live = process.env.LOG_LEVEL === "debug" || process.env.LOG_LEVEL === "trace";
  const logger = createLogger({
    level: "debug",
    version: "integration-test",
    destination: {
      write(chunk: string) {
        lines.push(chunk.trimEnd());
        if (live) process.stdout.write(chunk);
      },
    },
  });
  onTestFailed(() => {
    process.stdout.write(`\n--- captured logs (${lines.length} lines) ---\n${lines.join("\n")}\n`);
  });
  return Object.assign(logger, { capturedLines: lines });
}

function redactCredentials(url: string): string {
  const parsed = new URL(url);
  parsed.username = parsed.username ? "***" : "";
  parsed.password = parsed.password ? "***" : "";
  return parsed.toString();
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\.$/, "");
}
