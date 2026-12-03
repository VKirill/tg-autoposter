import { chmod, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

import { Redis } from "ioredis";
import postgres from "postgres";

export const LOAD_DATABASE_NAME = "tg_autoposter_load";
const LOAD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
export const DEFAULT_LOAD_DATABASE_URL =
  "postgres://tg_autoposter:tg_autoposter@127.0.0.1:5433/tg_autoposter";
/** Contract default; `REDIS_URL` may select another non-zero database for parallel local runs. */
export const DEFAULT_LOAD_REDIS_URL = "redis://127.0.0.1:6380/15";

const SERVICES_HINT =
  "Start them with `docker compose -f docker/compose.dev.yml up -d` or set DATABASE_URL and REDIS_URL.";

export interface LoadEnvironment {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly encryptionKey: string;
  readonly fakeApiPort: number;
  readonly fakeApiControlPort: number;
  readonly httpPort: number;
  readonly dir: string;
  readonly mediaDir: string;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\.$/, "");
}

function redactCredentials(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.username = parsed.username ? "***" : "";
  parsed.password = parsed.password ? "***" : "";
  return parsed.toString();
}

function withDatabase(rawUrl: string, database: string): string {
  const parsed = new URL(rawUrl);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("could not allocate a free TCP port");
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

function redisDatabase(rawUrl: string): string {
  return new URL(rawUrl).pathname.replace(/^\//, "") || "0";
}

/** Creates the isolated load database and Redis namespace used by the harness. */
export async function prepareLoadEnvironment(): Promise<LoadEnvironment> {
  const sourceDatabaseUrl = process.env.DATABASE_URL ?? DEFAULT_LOAD_DATABASE_URL;
  const redisUrl = process.env.REDIS_URL ?? DEFAULT_LOAD_REDIS_URL;
  if (redisDatabase(redisUrl) === "0") {
    throw new Error("Load test refuses Redis database 0; use a dedicated non-zero database.");
  }

  const adminUrl = withDatabase(sourceDatabaseUrl, "postgres");
  const admin = postgres(adminUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    await admin`select 1`;
    const existing = await admin`select 1 from pg_database where datname = ${LOAD_DATABASE_NAME}`;
    if (existing.length === 0) {
      try {
        await admin.unsafe(`CREATE DATABASE ${LOAD_DATABASE_NAME}`);
      } catch (error) {
        // A concurrent local run may have created it first.
        if ((error as { code?: string }).code !== "42P04") throw error;
      }
    }
  } catch (error) {
    throw new Error(
      `Load test needs Postgres at ${redactCredentials(adminUrl)}: ${errorText(error)}. ${SERVICES_HINT}`,
      { cause: error },
    );
  } finally {
    await admin.end({ timeout: 1 }).catch(() => undefined);
  }

  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 5_000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  try {
    await redis.connect();
    await redis.flushdb();
  } catch (error) {
    throw new Error(
      `Load test needs Redis at ${redactCredentials(redisUrl)}: ${errorText(error)}. ${SERVICES_HINT}`,
      { cause: error },
    );
  } finally {
    redis.disconnect();
  }

  const dir = path.resolve("tmp/load");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const mediaDir = path.join(dir, "media");
  await mkdir(mediaDir, { recursive: true, mode: 0o700 });
  await mkdir(path.join(dir, "profiles"), { recursive: true, mode: 0o700 });

  const [fakeApiPort, fakeApiControlPort, httpPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
  ]);
  return {
    databaseUrl: withDatabase(sourceDatabaseUrl, LOAD_DATABASE_NAME),
    redisUrl,
    encryptionKey: LOAD_ENCRYPTION_KEY,
    fakeApiPort,
    fakeApiControlPort,
    httpPort,
    dir,
    mediaDir,
  };
}
