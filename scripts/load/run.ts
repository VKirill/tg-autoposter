import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Redis } from "ioredis";

import {
  closeRedis,
  createRedisConnection,
  createSystemQueue,
} from "../../src/infrastructure/queue/index.js";
import { createDatabase } from "../../src/infrastructure/db/index.js";
import { createLogger } from "../../src/infrastructure/logger/index.js";
import { ALLOWED_UPDATES } from "../../src/infrastructure/telegram/index.js";
import type { FakeBotApiFastStats } from "../../test/support/fake-bot-api.js";
import { prepareLoadEnvironment, type LoadEnvironment } from "./env.js";
import { burst, type BurstResult } from "./publish-burst.js";
import { loadBotToken, seedBots, type LoadBot } from "./seed.js";
import { flood, type FloodResult } from "./webhook-flood.js";

interface LoadFlags {
  readonly bots: number;
  readonly rate: number;
  readonly duration: number;
  readonly posts: number;
  readonly skipFlood: boolean;
  readonly skipBurst: boolean;
}

interface ManagedProcess {
  readonly role: string;
  readonly child: ChildProcess;
  readonly logFile: string;
}

const TARGET_P95_MS = 200;
const TARGET_BURST_S = 600;

function parseFlags(argv: readonly string[]): LoadFlags {
  const flags = {
    bots: 1000,
    rate: 200,
    duration: 120,
    posts: 5000,
    skipFlood: false,
    skipBurst: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--skip-flood") {
      flags.skipFlood = true;
      continue;
    }
    if (arg === "--skip-burst") {
      flags.skipBurst = true;
      continue;
    }
    const value = argv[index + 1];
    if (arg === "--bots" && value) {
      flags.bots = Number(value);
      index += 1;
      continue;
    }
    if (arg === "--rate" && value) {
      flags.rate = Number(value);
      index += 1;
      continue;
    }
    if (arg === "--duration" && value) {
      flags.duration = Number(value);
      index += 1;
      continue;
    }
    if (arg === "--posts" && value) {
      flags.posts = Number(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown load:test flag: ${arg ?? ""}`);
  }
  for (const [name, value] of [
    ["bots", flags.bots],
    ["rate", flags.rate],
    ["duration", flags.duration],
    ["posts", flags.posts],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be positive`);
  }
  if (!Number.isInteger(flags.bots) || !Number.isInteger(flags.posts)) {
    throw new Error("--bots and --posts must be integers");
  }
  return flags;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tail(logFile: string, lines = 50): Promise<string> {
  try {
    const content = await readFile(logFile, "utf8");
    return content.trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "<log file is not readable>";
  }
}

function spawnRole(
  role: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  dir: string,
): ManagedProcess {
  const logFile = path.join(dir, `${role}.log`);
  const fd = openSync(logFile, "w");
  const child = spawn(process.execPath, [...args], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", fd, fd],
  });
  child.once("close", () => closeSync(fd));
  return { role, child, logFile };
}

function exitPromise(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

async function runMigrate(env: NodeJS.ProcessEnv, dir: string): Promise<void> {
  const migrate = spawnRole("migrate", ["dist/apps/migrate.js"], env, dir);
  const code = await exitPromise(migrate.child);
  if (code === 0) return;
  throw new Error(`migrate exited with code ${code}\n${await tail(migrate.logFile)}`);
}

async function waitReady(baseUrl: string, processes: readonly ManagedProcess[]): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    for (const managed of processes) {
      if (managed.child.exitCode !== null) {
        throw new Error(
          `${managed.role} exited early with code ${managed.child.exitCode}\n${await tail(managed.logFile)}`,
        );
      }
    }
    try {
      const response = await fetch(`${baseUrl}/readyz`);
      if (response.status === 200) return;
    } catch {
      // The server is still starting.
    }
    if (Date.now() >= deadline) throw new Error("webhook server did not become ready in 60 s");
    await sleep(250);
  }
}

async function waitWorkerReady(managed: ManagedProcess, redis: Redis): Promise<void> {
  const queue = createSystemQueue(redis);
  try {
    const job = await queue.add(
      "ping",
      { requestId: randomUUID() },
      { jobId: `load-ready-${randomUUID()}` },
    );
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (managed.child.exitCode !== null) {
        throw new Error(
          `${managed.role} exited early with code ${managed.child.exitCode}\n${await tail(managed.logFile)}`,
        );
      }
      if ((await job.getState()) === "completed") return;
      if (Date.now() >= deadline) throw new Error("worker did not become ready in 60 s");
      await sleep(250);
    }
  } finally {
    await queue.close();
  }
}

async function stopProcess(managed: ManagedProcess): Promise<void> {
  if (managed.child.exitCode !== null) return;
  const exited = exitPromise(managed.child);
  managed.child.kill("SIGTERM");
  const code = await Promise.race([exited, sleep(15_000).then(() => "timeout" as const)]);
  if (code === "timeout") {
    managed.child.kill("SIGKILL");
    await Promise.race([exited, sleep(2_000)]);
  }
}

function processExitWatch(managed: ManagedProcess): Promise<never> {
  if (managed.child.exitCode !== null) {
    return (async () => {
      throw new Error(
        `${managed.role} exited early with code ${managed.child.exitCode}\n${await tail(managed.logFile)}`,
      );
    })();
  }
  return new Promise((_, reject) => {
    managed.child.once("exit", (code) => {
      void tail(managed.logFile).then((lines) => {
        reject(new Error(`${managed.role} exited early with code ${code}\n${lines}`));
      });
    });
  });
}

/** Runs one phase and fails fast with a process log tail when a child dies underneath it. */
async function withProcessWatch<T>(
  work: Promise<T>,
  processes: readonly ManagedProcess[],
): Promise<T> {
  const watches = processes.map(processExitWatch);
  for (const watch of watches) watch.catch(() => undefined);
  return Promise.race([work, Promise.race(watches)]);
}

function childEnv(env: LoadEnvironment, baseUrl: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    NODE_ENV: "production",
    LOG_LEVEL: "warn",
    DATABASE_URL: env.databaseUrl,
    WEBHOOK_DATABASE_POOL_MAX: "70",
    REDIS_URL: env.redisUrl,
    ENCRYPTION_KEY: env.encryptionKey,
    TELEGRAM_API_ROOT: `http://127.0.0.1:${env.fakeApiPort}`,
    PUBLIC_BASE_URL: baseUrl,
    UPDATES_MODE: "webhook",
    HTTP_HOST: "127.0.0.1",
    HTTP_PORT: String(env.httpPort),
    HOSTED_MODE: "false",
    MEDIA_DIR: env.mediaDir,
    APP_VERSION: process.env.APP_VERSION ?? "load-test",
    SHUTDOWN_TIMEOUT_MS: "5000",
    WEBHOOK_UPDATE_PROCESSING: "queue",
    WEBHOOK_TIMING: "1",
    ...(process.env.LOAD_CPU_PROFILE === "1"
      ? { NODE_OPTIONS: `--cpu-prof --cpu-prof-dir=${path.join(env.dir, "profiles")}` }
      : {}),
  };
}

function commitSha(): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim();
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return "unknown";
  }
}

function ms(value: number | undefined): string {
  return value === undefined ? "—" : value.toFixed(1);
}

function markdownRow(
  flags: LoadFlags,
  floodResult: FloodResult | null,
  burstResult: BurstResult | null,
  verdict: string,
): string {
  const errors = floodResult ? floodResult.non200 + floodResult.networkErrors : 0;
  return `| ${new Date().toISOString().slice(0, 10)} | Mac mini M4 | ${commitSha()} | ${flags.bots} | ${flags.rate} | ${flags.duration} | ${ms(floodResult?.latency.p50)} | ${ms(floodResult?.latency.p95)} | ${ms(floodResult?.latency.p99)} | ${errors} | ${burstResult?.publishedWithinS ?? "—"} | ${burstResult?.duplicateSends ?? "—"} | ${verdict} |`;
}

async function ensureBuild(): Promise<void> {
  try {
    await Promise.all(
      ["dist/apps/migrate.js", "dist/apps/webhook-server.js", "dist/apps/worker.js"].map((file) =>
        access(file),
      ),
    );
  } catch {
    throw new Error("dist apps are missing; run `pnpm build` first (`pnpm load:test` does it)");
  }
}

async function registerLoadWebhooks(
  fakeApiUrl: string,
  bots: readonly LoadBot[],
  baseUrl: string,
): Promise<void> {
  for (let start = 0; start < bots.length; start += 100) {
    await Promise.all(
      bots.slice(start, start + 100).map(async (bot) => {
        const token = loadBotToken(bot.telegramBotId);
        const webhookUrl = `${baseUrl}/webhook/${bot.botId}/${bot.secret}`;
        const response = await fetch(`${fakeApiUrl}/bot${token}/setWebhook`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: bot.secret,
            allowed_updates: [...ALLOWED_UPDATES],
            drop_pending_updates: false,
            max_connections: 40,
          }),
        });
        await response.text();
        if (!response.ok) throw new Error("fake Bot API rejected load webhook registration");
      }),
    );
  }
}

async function waitFakeApiReady(controlUrl: string, managed: ManagedProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (managed.child.exitCode !== null) {
      throw new Error(
        `${managed.role} exited early with code ${managed.child.exitCode}\n${await tail(managed.logFile)}`,
      );
    }
    const response = await fetch(`${controlUrl}/stats`).catch(() => null);
    if (response) {
      if (response.status === 200) {
        await response.text();
        return;
      }
      await response.text();
    }
    if (Date.now() >= deadline) throw new Error("fake Bot API did not become ready in 20 s");
    await sleep(100);
  }
}

async function fetchFakeApiStats(controlUrl: string): Promise<FakeBotApiFastStats> {
  const response = await fetch(`${controlUrl}/stats`);
  if (!response.ok) throw new Error("fake Bot API stats are unavailable");
  return (await response.json()) as FakeBotApiFastStats;
}

function targetFailures(
  floodResult: FloodResult | null,
  burstResult: BurstResult | null,
  posts: number,
): string[] {
  const failures: string[] = [];
  if (floodResult) {
    if (floodResult.latency.p95 >= TARGET_P95_MS) {
      failures.push(`p95 ${floodResult.latency.p95.toFixed(1)} ms >= ${TARGET_P95_MS} ms`);
    }
    if (floodResult.non200 + floodResult.networkErrors > 0) {
      failures.push(`${floodResult.non200 + floodResult.networkErrors} webhook errors`);
    }
  }
  if (burstResult) {
    if (burstResult.published < posts) {
      failures.push(`published ${burstResult.published}/${posts}`);
    }
    if (burstResult.publishedWithinS > TARGET_BURST_S) {
      failures.push(`burst took ${burstResult.publishedWithinS} s`);
    }
    if (burstResult.duplicateSends > 0) {
      failures.push(`${burstResult.duplicateSends} duplicate sends`);
    }
    if (burstResult.failed + burstResult.unknown > 0) {
      failures.push(`${burstResult.failed + burstResult.unknown} failed or unknown posts`);
    }
  }
  return failures;
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));
  await ensureBuild();

  console.log(`load: preparing isolated database and Redis (bots=${flags.bots})`);
  const env = await prepareLoadEnvironment();
  const baseUrl = `http://127.0.0.1:${env.httpPort}`;
  const logger = createLogger({ level: "silent", version: "load-test" });
  const database = createDatabase({ url: env.databaseUrl, logger, maxConnections: 10 });
  const redis = createRedisConnection({ url: env.redisUrl, logger, role: "queue" });
  const processes: ManagedProcess[] = [];
  let floodResult: FloodResult | null = null;
  let burstResult: BurstResult | null = null;

  try {
    const processEnv = childEnv(env, baseUrl);
    console.log("load: running migrations");
    await runMigrate(processEnv, env.dir);

    console.log(`load: seeding ${flags.bots} bots`);
    const bots = await seedBots(flags.bots, {
      db: database.db,
      encryptionKey: env.encryptionKey,
      dir: env.dir,
      publicBaseUrl: baseUrl,
    });

    const fakeApiUrl = `http://127.0.0.1:${env.fakeApiPort}`;
    const fakeApiControlUrl = `http://127.0.0.1:${env.fakeApiControlPort}`;
    const fakeProcess = spawnRole(
      "fake-bot-api",
      [
        "--import",
        "tsx",
        "scripts/load/fake-api.ts",
        String(env.fakeApiPort),
        String(env.fakeApiControlPort),
        path.join(env.dir, "bots.json"),
      ],
      { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      env.dir,
    );
    processes.push(fakeProcess);
    await waitFakeApiReady(fakeApiControlUrl, fakeProcess);
    await registerLoadWebhooks(fakeApiUrl, bots, baseUrl);

    console.log("load: starting webhook-server and worker");
    processes.push(
      spawnRole("webhook-server", ["dist/apps/webhook-server.js"], processEnv, env.dir),
    );
    processes.push(spawnRole("worker", ["dist/apps/worker.js"], processEnv, env.dir));
    await waitReady(baseUrl, processes);
    const workerProcess = processes.find((managed) => managed.role === "worker");
    if (workerProcess) await waitWorkerReady(workerProcess, redis);
    console.log("load: processes ready");

    if (!flags.skipFlood) {
      console.log(`load: webhook flood ${flags.rate}/s for ${flags.duration}s`);
      floodResult = await withProcessWatch(
        flood({
          bots,
          rate: flags.rate,
          durationS: flags.duration,
          baseUrl,
          onProgress: (sent, p95) => {
            console.log(
              `load: flood progress sent=${sent} p95=${p95 === null ? "—" : p95.toFixed(1)}ms`,
            );
          },
        }),
        processes,
      );
      console.log(
        `load: flood done sent=${floodResult.sent} p95=${floodResult.latency.p95.toFixed(1)}ms errors=${floodResult.non200 + floodResult.networkErrors}`,
      );
    }

    if (!flags.skipBurst) {
      console.log(`load: publish burst of ${flags.posts} posts`);
      burstResult = await withProcessWatch(
        burst({
          bots,
          posts: flags.posts,
          db: database.db,
          redis,
          fakeApi: { fastStats: () => fetchFakeApiStats(fakeApiControlUrl) },
          onProgress: (published, total) =>
            console.log(`load: burst progress ${published}/${total}`),
        }),
        processes,
      );
      console.log(
        `load: burst done published=${burstResult.published}/${burstResult.posts} within=${burstResult.publishedWithinS}s duplicates=${burstResult.duplicateSends}`,
      );
    }

    console.log("load: stopping child processes");
    for (const managed of [...processes].reverse()) await stopProcess(managed);

    const failures = targetFailures(floodResult, burstResult, flags.posts);
    const verdict = failures.length === 0 ? "pass" : "fail";
    const summary = {
      at: new Date().toISOString(),
      commit: commitSha(),
      targets: {
        webhookP95MsBelow: TARGET_P95_MS,
        webhookErrors: 0,
        burstWithinS: TARGET_BURST_S,
        duplicateSends: 0,
        failedOrUnknown: 0,
      },
      flags,
      flood: floodResult,
      burst: burstResult,
      failures,
      verdict,
    };
    await writeFile(
      path.join(env.dir, "result.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
      "utf8",
    );
    console.log(JSON.stringify(summary, null, 2));
    console.log(markdownRow(flags, floodResult, burstResult, verdict));
    return failures.length === 0 ? 0 : 1;
  } finally {
    if (processes.some((managed) => managed.child.exitCode === null)) {
      console.log("load: stopping child processes");
    }
    for (const managed of [...processes].reverse()) await stopProcess(managed);
    await closeRedis(redis).catch(() => undefined);
    await database.close().catch(() => undefined);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`load: ${message}`);
    process.exitCode = 1;
  });
