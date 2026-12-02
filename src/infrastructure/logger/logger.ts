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
  "notionToken",
  "*.notionToken",
  "privateKey",
  "*.privateKey",
  "session",
  "*.session",
  "serviceAccount",
  "*.serviceAccount",
] as const;

const QUERY_PATTERN = /\?.*$/s;
const WEBHOOK_SECRET_PATTERN = /^(\/webhook\/[^/]+\/)[^/?#]+/;

/**
 * Removes the query string and the webhook secret path segment from a URL path,
 * so request logs never carry secrets.
 */
export function redactUrl(url: string): string {
  return url.replace(QUERY_PATTERN, "").replace(WEBHOOK_SECRET_PATTERN, `$1${REDACTED}`);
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
    serializers: { err: stdSerializers.err, error: stdSerializers.err },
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
