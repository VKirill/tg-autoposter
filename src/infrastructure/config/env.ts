import { z } from "zod";

import { isValidTimeZone } from "../../shared/index.js";

export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const NODE_ENVS = ["development", "test", "production"] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

/** Optional keys reported at DEBUG when unset (names only, never values). */
export const OPTIONAL_KEYS = ["PUBLIC_BASE_URL", "ENCRYPTION_KEY_PREVIOUS"] as const;

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

/** 32 bytes in standard base64 (`openssl rand -base64 32`). Never echoes the value. */
function isBase64Key32(value: string): boolean {
  return /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, "base64").length === 32;
}

const envSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVS).default("development"),
  LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(LOG_LEVELS).optional()),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  HTTP_HOST: z.preprocess(emptyToUndefined, z.string().min(1).default("0.0.0.0")),
  HTTP_PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(65535).default(3000),
  ),
  PUBLIC_BASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https?$/ }).optional()),
  APP_VERSION: z.preprocess(emptyToUndefined, z.string().min(1).default("dev")),
  SHUTDOWN_TIMEOUT_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(100).max(120_000).default(10_000),
  ),
  ENCRYPTION_KEY: z.preprocess(
    emptyToUndefined,
    z.string().refine(isBase64Key32, {
      message: "must be base64 of exactly 32 bytes (openssl rand -base64 32)",
    }),
  ),
  ENCRYPTION_KEY_PREVIOUS: z.preprocess(
    emptyToUndefined,
    z.string().refine(isBase64Key32, { message: "must be base64 of exactly 32 bytes" }).optional(),
  ),
  DEFAULT_LOCALE: z.preprocess(emptyToUndefined, z.enum(["ru", "en"]).default("ru")),
  DEFAULT_TIMEZONE: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine(isValidTimeZone, { message: "must be an IANA time zone such as Europe/Moscow" })
      .default("Europe/Moscow"),
  ),
  TELEGRAM_API_ROOT: z.preprocess(
    emptyToUndefined,
    z.url({ protocol: /^https?$/ }).default("https://api.telegram.org"),
  ),
  BOT_SEND_RATE_PER_SECOND: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(30).default(25),
  ),
});

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly logLevel: LogLevel;
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly httpHost: string;
  readonly httpPort: number;
  readonly publicBaseUrl: string | undefined;
  readonly appVersion: string;
  readonly shutdownTimeoutMs: number;
  /** Base64 key for secrets at rest (AES-256-GCM). Never logged. */
  readonly encryptionKey: string;
  /** Previous base64 key, accepted for decryption during rotation. Never logged. */
  readonly encryptionKeyPrevious: string | undefined;
  /** Locale for new users whose Telegram language is unknown. */
  readonly defaultLocale: "ru" | "en";
  /** IANA time zone for new channels. */
  readonly defaultTimezone: string;
  /** Bot API server root; a Local Bot API server is `http://telegram-bot-api:8081`. */
  readonly telegramApiRoot: string;
  /** Sends per second per bot in jobs (Telegram allows about 30). */
  readonly botSendRatePerSecond: number;
  /** Names of optional keys that were not set. */
  readonly unsetOptionalKeys: readonly string[];
}

export interface ConfigIssue {
  readonly key: string;
  readonly reason: string;
}

/** Invalid configuration. Lists keys and reasons only; values are never included. */
export class ConfigError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    const details = issues.map((issue) => `${issue.key}: ${issue.reason}`).join("; ");
    super(`Invalid configuration: ${details}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function describeIssue(issue: z.core.$ZodIssue, source: NodeJS.ProcessEnv): ConfigIssue {
  const key = issue.path.map(String).join(".") || "(root)";
  const raw = source[key];
  if (raw === undefined || raw.trim() === "") {
    return { key, reason: "is required" };
  }
  // Zod messages describe the expectation; they do not echo the input value.
  return { key, reason: issue.message };
}

/** Parses an environment object into a frozen typed config. Throws ConfigError. */
export function parseConfig(source: NodeJS.ProcessEnv): AppConfig {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((issue) => describeIssue(issue, source)));
  }

  const env = result.data;
  const unsetOptionalKeys = OPTIONAL_KEYS.filter((key) => env[key] === undefined);

  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL ?? (env.NODE_ENV === "development" ? "debug" : "info"),
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    httpHost: env.HTTP_HOST,
    httpPort: env.HTTP_PORT,
    publicBaseUrl: env.PUBLIC_BASE_URL,
    appVersion: env.APP_VERSION,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    encryptionKey: env.ENCRYPTION_KEY,
    encryptionKeyPrevious: env.ENCRYPTION_KEY_PREVIOUS,
    defaultLocale: env.DEFAULT_LOCALE,
    defaultTimezone: env.DEFAULT_TIMEZONE,
    telegramApiRoot: env.TELEGRAM_API_ROOT,
    botSendRatePerSecond: env.BOT_SEND_RATE_PER_SECOND,
    unsetOptionalKeys: Object.freeze([...unsetOptionalKeys]),
  });
}

let cached: AppConfig | undefined;

/** Parses `process.env` once and returns the same frozen object afterwards. */
export function loadConfig(): AppConfig {
  cached ??= parseConfig(process.env);
  return cached;
}

/** Non-secret summary for the `config loaded` log line. */
export function describeConfig(config: AppConfig) {
  return {
    env: config.nodeEnv,
    port: config.httpPort,
    version: config.appVersion,
    logLevel: config.logLevel,
    defaultLocale: config.defaultLocale,
    defaultTimezone: config.defaultTimezone,
    telegramApiRoot: config.telegramApiRoot,
  };
}
