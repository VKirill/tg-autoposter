import path from "node:path";

import { z } from "zod";

import { isValidTimeZone } from "../../shared/index.js";
import { BOT_TOKEN_PATTERN } from "../telegram/bot-token.js";

export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const NODE_ENVS = ["development", "test", "production"] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

/** Optional keys reported at DEBUG when unset (names only, never values). */
export const OPTIONAL_KEYS = [
  "PUBLIC_BASE_URL",
  "ENCRYPTION_KEY_PREVIOUS",
  "BOT_TOKEN",
  "ADMIN_TELEGRAM_IDS",
  "ALERT_CHAT_ID",
  "LLM_API_KEY",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "TELEGRAM_API_ID",
  "TELEGRAM_API_HASH",
  "MTPROTO_SESSION",
  "SUPPORT_URL",
  "UPDATES_CHANNEL_URL",
] as const;

export const DEFAULT_TELEGRAM_API_ROOT = "https://api.telegram.org";

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export interface GoogleServiceAccount {
  readonly clientEmail: string;
  readonly privateKey: string;
}

/** Decodes a base64 service-account JSON key; returns null without exposing the input. */
export function parseServiceAccount(raw: string): GoogleServiceAccount | null {
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    const value: unknown = JSON.parse(decoded);
    if (value === null || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const clientEmail = record.client_email;
    const privateKey = record.private_key;
    if (typeof clientEmail !== "string" || !clientEmail.includes("@")) return null;
    if (typeof privateKey !== "string" || !privateKey.includes("BEGIN PRIVATE KEY")) return null;
    return { clientEmail, privateKey };
  } catch {
    return null;
  }
}

export const GOOGLE_SERVICE_ACCOUNT_ISSUE =
  "must be base64 of a service account JSON with client_email and private_key";

function parseServiceAccountOrIssue(raw: string, ctx: z.RefinementCtx): GoogleServiceAccount {
  const parsed = parseServiceAccount(raw);
  if (parsed) return parsed;
  ctx.addIssue({ code: "custom", message: GOOGLE_SERVICE_ACCOUNT_ISSUE });
  return z.NEVER;
}

/** 32 bytes in standard base64 (`openssl rand -base64 32`). Never echoes the value. */
function isBase64Key32(value: string): boolean {
  return /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, "base64").length === 32;
}

const envSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVS).default("development"),
  LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(LOG_LEVELS).optional()),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  WEBHOOK_DATABASE_POOL_MAX: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(200).default(10),
  ),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  HTTP_HOST: z.preprocess(emptyToUndefined, z.string().min(1).default("0.0.0.0")),
  HTTP_PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(65535).default(3000),
  ),
  PUBLIC_BASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https?$/ }).optional()),
  RICH_MESSAGES_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().default(false)),
  MEDIA_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default("/data/media")),
  LLM_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  LLM_BASE_URL: z.preprocess(
    emptyToUndefined,
    z.url({ protocol: /^https?$/ }).default("https://api.deepseek.com"),
  ),
  LLM_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).default("deepseek-flash")),
  LLM_DAILY_LIMIT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(10_000).default(30),
  ),
  GOOGLE_SERVICE_ACCOUNT_JSON: z.preprocess(
    emptyToUndefined,
    z.string().transform(parseServiceAccountOrIssue).optional(),
  ),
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
    z.url({ protocol: /^https?$/ }).default(DEFAULT_TELEGRAM_API_ROOT),
  ),
  BOT_SEND_RATE_PER_SECOND: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(30).default(25),
  ),
  TELEGRAM_API_ID: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional()),
  TELEGRAM_API_HASH: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[0-9a-f]{32}$/, "must be 32 lowercase hex characters")
      .optional(),
  ),
  MTPROTO_SESSION: z.preprocess(emptyToUndefined, z.string().min(20).optional()),
  BOT_TOKEN: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(BOT_TOKEN_PATTERN, { message: "must look like <bot id>:<secret> from @BotFather" })
      .optional(),
  ),
  ADMIN_TELEGRAM_IDS: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^\s*\d{1,15}(\s*,\s*\d{1,15})*\s*$/, {
        message: "must be comma-separated numeric Telegram user ids",
      })
      .optional(),
  ),
  ALERT_CHAT_ID: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^-?\d{1,16}$/, "must be a numeric Telegram chat id")
      .transform(Number)
      .optional(),
  ),
  HOSTED_MODE: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).default("false")),
  UPDATES_MODE: z.preprocess(
    emptyToUndefined,
    z.enum(["auto", "webhook", "polling"]).default("auto"),
  ),
  WEBHOOK_UPDATE_PROCESSING: z.preprocess(
    emptyToUndefined,
    z.enum(["queue", "inline"]).default("queue"),
  ),
  WEBHOOK_TIMING: z.preprocess(emptyToUndefined, z.stringbool().default(false)),
  SOURCE_CODE_URL: z.preprocess(
    emptyToUndefined,
    z.url({ protocol: /^https?$/ }).default("https://github.com/VKirill/tg-autoposter"),
  ),
  SUPPORT_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
  UPDATES_CHANNEL_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
});

export const ENV_KEYS = Object.keys(envSchema.shape) as readonly string[];

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly logLevel: LogLevel;
  readonly databaseUrl: string;
  /** PostgreSQL connections of the webhook process; workers keep the small default pool. */
  readonly webhookDatabasePoolMax: number;
  readonly redisUrl: string;
  readonly httpHost: string;
  readonly httpPort: number;
  readonly publicBaseUrl: string | undefined;
  /** Offer rich messages as a long-post format (Bot API sendRichMessage). */
  readonly richMessagesEnabled: boolean;
  /** Absolute directory for link-preview images and processed media. */
  readonly mediaDir: string;
  /** DeepSeek/OpenAI-compatible key; empty hides every AI control. Never logged. */
  readonly llmApiKey: string | undefined;
  /** OpenAI-compatible base URL of the LLM provider. */
  readonly llmBaseUrl: string;
  /** Model id sent to the LLM provider. */
  readonly llmModel: string;
  /** AI requests one user may make per UTC day. */
  readonly llmDailyLimit: number;
  /** Google service account for Sheets sync. Never logged. */
  readonly googleServiceAccount: GoogleServiceAccount | undefined;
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
  /** my.telegram.org application id for the Local Bot API and MTProto. Never logged. */
  readonly telegramApiId: number | undefined;
  /** my.telegram.org application hash. Never logged. */
  readonly telegramApiHash: string | undefined;
  /** MTProto service session for post views. Never logged. */
  readonly mtprotoSession: string | undefined;
  /** All three MTProto keys are set. */
  readonly mtprotoEnabled: boolean;
  /** Primary bot token; without it no bot runs. Never logged. */
  readonly botToken: string | undefined;
  /** Instance admins; the first one owns the instance tenant. */
  readonly adminTelegramIds: readonly number[];
  /** Telegram chat that receives instance alerts; unset means every instance admin. */
  readonly alertChatId: number | undefined;
  /** The owner's public instance: anyone may connect a bot; claiming is disabled. */
  readonly hostedMode: boolean;
  /** Resolved from `UPDATES_MODE` (`auto` → webhook when `PUBLIC_BASE_URL` is set). */
  readonly updatesMode: "webhook" | "polling";
  /** `queue` scales webhook handling through the worker; `inline` is the legacy single-process path. */
  readonly webhookUpdateProcessing: "queue" | "inline";
  /** Adds Server-Timing phase measurements to webhook responses (load-test diagnostics). */
  readonly webhookTiming: boolean;
  readonly sourceCodeUrl: string;
  /** Support chat or bot link shown in /help. */
  readonly supportUrl: string | undefined;
  /** Service news channel link shown in /help. */
  readonly updatesChannelUrl: string | undefined;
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

/** Rules that involve several keys; reasons never echo values. */
function crossFieldIssues(
  env: z.infer<typeof envSchema>,
  updatesMode: "webhook" | "polling",
  hostedMode: boolean,
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (env.UPDATES_MODE === "webhook" && !env.PUBLIC_BASE_URL) {
    issues.push({ key: "UPDATES_MODE", reason: "webhook mode requires PUBLIC_BASE_URL" });
  }
  if (hostedMode && updatesMode === "polling") {
    issues.push({
      key: "HOSTED_MODE",
      reason: "hosted mode requires webhook updates (set PUBLIC_BASE_URL)",
    });
  }
  if (hostedMode && !env.BOT_TOKEN) {
    issues.push({ key: "BOT_TOKEN", reason: "is required when HOSTED_MODE=true" });
  }
  if (env.MTPROTO_SESSION && (!env.TELEGRAM_API_ID || !env.TELEGRAM_API_HASH)) {
    issues.push({
      key: "MTPROTO_SESSION",
      reason: "requires TELEGRAM_API_ID and TELEGRAM_API_HASH",
    });
  }
  if (
    updatesMode === "webhook" &&
    env.PUBLIC_BASE_URL?.startsWith("http:") &&
    env.TELEGRAM_API_ROOT === DEFAULT_TELEGRAM_API_ROOT
  ) {
    issues.push({ key: "PUBLIC_BASE_URL", reason: "must use https for Telegram webhooks" });
  }
  return issues;
}

/** Parses an environment object into a frozen typed config. Throws ConfigError. */
export function parseConfig(source: NodeJS.ProcessEnv): AppConfig {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((issue) => describeIssue(issue, source)));
  }

  const env = result.data;
  const updatesMode =
    env.UPDATES_MODE === "auto" ? (env.PUBLIC_BASE_URL ? "webhook" : "polling") : env.UPDATES_MODE;
  const hostedMode = env.HOSTED_MODE === "true";
  const issues = crossFieldIssues(env, updatesMode, hostedMode);
  if (issues.length > 0) throw new ConfigError(issues);

  const adminTelegramIds = [
    ...new Set(
      (env.ADMIN_TELEGRAM_IDS ?? "")
        .split(",")
        .filter((part) => part.trim() !== "")
        .map((part) => Number(part.trim())),
    ),
  ];
  const unsetOptionalKeys = OPTIONAL_KEYS.filter((key) => env[key] === undefined);

  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL ?? (env.NODE_ENV === "development" ? "debug" : "info"),
    databaseUrl: env.DATABASE_URL,
    webhookDatabasePoolMax: env.WEBHOOK_DATABASE_POOL_MAX,
    redisUrl: env.REDIS_URL,
    httpHost: env.HTTP_HOST,
    httpPort: env.HTTP_PORT,
    publicBaseUrl: env.PUBLIC_BASE_URL,
    richMessagesEnabled: env.RICH_MESSAGES_ENABLED,
    mediaDir: path.resolve(env.MEDIA_DIR),
    llmApiKey: env.LLM_API_KEY,
    llmBaseUrl: env.LLM_BASE_URL,
    llmModel: env.LLM_MODEL,
    llmDailyLimit: env.LLM_DAILY_LIMIT,
    googleServiceAccount: env.GOOGLE_SERVICE_ACCOUNT_JSON,
    appVersion: env.APP_VERSION,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    encryptionKey: env.ENCRYPTION_KEY,
    encryptionKeyPrevious: env.ENCRYPTION_KEY_PREVIOUS,
    defaultLocale: env.DEFAULT_LOCALE,
    defaultTimezone: env.DEFAULT_TIMEZONE,
    telegramApiRoot: env.TELEGRAM_API_ROOT,
    botSendRatePerSecond: env.BOT_SEND_RATE_PER_SECOND,
    telegramApiId: env.TELEGRAM_API_ID,
    telegramApiHash: env.TELEGRAM_API_HASH,
    mtprotoSession: env.MTPROTO_SESSION,
    mtprotoEnabled: Boolean(env.TELEGRAM_API_ID && env.TELEGRAM_API_HASH && env.MTPROTO_SESSION),
    botToken: env.BOT_TOKEN,
    adminTelegramIds: Object.freeze(adminTelegramIds),
    alertChatId: env.ALERT_CHAT_ID,
    hostedMode,
    updatesMode,
    webhookUpdateProcessing: env.WEBHOOK_UPDATE_PROCESSING,
    webhookTiming: env.WEBHOOK_TIMING,
    sourceCodeUrl: env.SOURCE_CODE_URL,
    supportUrl: env.SUPPORT_URL,
    updatesChannelUrl: env.UPDATES_CHANNEL_URL,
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
    richMessagesEnabled: config.richMessagesEnabled,
    mediaDir: config.mediaDir,
    llm: config.llmApiKey !== undefined,
    googleSheets: config.googleServiceAccount !== undefined,
    hostedMode: config.hostedMode,
    updatesMode: config.updatesMode,
    adminCount: config.adminTelegramIds.length,
    primaryBotConfigured: Boolean(config.botToken),
  };
}
