import { pino, stdSerializers, stdTimeFunctions } from "pino";
import type { DestinationStream, Logger, LoggerOptions } from "pino";

export type { Logger } from "pino";

export const SERVICE_NAME = "tg-autoposter";
export const REDACTED = "[redacted]";

/**
 * Fields never written to logs: bot tokens, auth headers, Mini App initData,
 * post content, payment payloads and generic secrets.
 */
export const REDACT_PATHS = [
  "token",
  "*.token",
  "botToken",
  "*.botToken",
  "authorization",
  "*.authorization",
  "headers.authorization",
  "req.headers.authorization",
  'headers["x-telegram-bot-api-secret-token"]',
  'req.headers["x-telegram-bot-api-secret-token"]',
  "initData",
  "*.initData",
  "text",
  "*.text",
  "caption",
  "*.caption",
  "payment",
  "*.payment",
  "secret",
  "*.secret",
  "password",
  "*.password",
  "webhookSecret",
  "*.webhookSecret",
  "secretToken",
  "*.secretToken",
  "encryptedToken",
  "*.encryptedToken",
  "apiKey",
  "*.apiKey",
  "apiHash",
  "*.apiHash",
  "telegramApiHash",
  "*.telegramApiHash",
  "mtprotoSession",
  "*.mtprotoSession",
  "notionToken",
  "*.notionToken",
  "privateKey",
  "*.privateKey",
  "session",
  "*.session",
  "serviceAccount",
  "*.serviceAccount",
  "prompt",
  "*.prompt",
  "completion",
  "*.completion",
  "llmApiKey",
  "*.llmApiKey",
] as const;

const QUERY_PATTERN = /\?.*$/s;
const WEBHOOK_SECRET_PATTERN = /^(\/webhook\/[^/]+\/)[^/?#]+/;
const MEDIA_TOKEN_PATTERN = /^(\/m\/)[^/?#]+/;
const ICS_TOKEN_PATTERN = /^(\/ics\/)[^/?#]+/;

/**
 * Removes the query string and secret path segments (webhook secrets, media
 * preview tokens) from a URL path, so request logs never carry secrets.
 */
export function redactUrl(url: string): string {
  return url
    .replace(QUERY_PATTERN, "")
    .replace(WEBHOOK_SECRET_PATTERN, `$1${REDACTED}`)
    .replace(MEDIA_TOKEN_PATTERN, `$1${REDACTED}`)
    .replace(ICS_TOKEN_PATTERN, `$1${REDACTED}`);
}

/**
 * Error fields that carry request data. grammY's `GrammyError.payload` holds
 * the whole Bot API request (post text, captions, media), so it never reaches logs.
 */
export const DROPPED_ERROR_FIELDS = ["payload"] as const;

/** `stdSerializers.err` without request payloads, also for `cause` chains. */
export function serializeError(error: unknown): unknown {
  const serialized = stdSerializers.err(error as Error) as unknown;
  return stripErrorFields(serialized, 0);
}

function stripErrorFields(value: unknown, depth: number): unknown {
  if (depth > 5 || value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  for (const field of DROPPED_ERROR_FIELDS) {
    if (field in record) record[field] = REDACTED;
  }
  if ("cause" in record) record.cause = stripErrorFields(record.cause, depth + 1);
  if ("error" in record) record.error = stripErrorFields(record.error, depth + 1);
  return record;
}

export interface CreateLoggerOptions {
  readonly level: string;
  readonly version: string;
  readonly pretty?: boolean;
  /** Custom destination, used by tests to capture output. */
  readonly destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const base: LoggerOptions = {
    level: options.level,
    base: { service: SERVICE_NAME, version: options.version },
    timestamp: stdTimeFunctions.isoTime,
    redact: { paths: [...REDACT_PATHS], censor: REDACTED },
    serializers: { err: serializeError, error: serializeError },
  };

  if (options.pretty && !options.destination) {
    return pino({
      ...base,
      transport: { target: "pino-pretty", options: { translateTime: "SYS:standard" } },
    });
  }

  const json: LoggerOptions = {
    ...base,
    formatters: { level: (label) => ({ level: label }) },
  };
  return options.destination ? pino(json, options.destination) : pino(json);
}

export interface LogContext {
  readonly tenantId?: string;
  readonly botId?: string;
  readonly jobId?: string;
  readonly queue?: string;
  readonly [key: string]: unknown;
}

/** Child logger carrying correlation fields; undefined fields are dropped. */
export function childLogger(parent: Logger, context: LogContext): Logger {
  const bindings = Object.fromEntries(
    Object.entries(context).filter(([, value]) => value !== undefined),
  );
  return parent.child(bindings);
}
