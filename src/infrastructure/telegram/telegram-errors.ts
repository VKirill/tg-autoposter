import { GrammyError, HttpError } from "grammy";

/**
 * Safe summary of a Telegram call failure for logs. Never contains the request
 * URL: grammY network errors can carry `https://…/bot<token>/method`.
 */
export interface TelegramErrorSummary {
  readonly kind: "api" | "http" | "other";
  readonly method?: string;
  readonly errorCode?: number;
  readonly description?: string;
  readonly retryAfter?: number;
}

const TOKEN_PATTERN = /\d{5,}:[A-Za-z0-9_-]{20,}/g;
const BOT_URL_PATTERN = /https?:\/\/\S*\/bot[^/\s]*/g;

/** Removes anything that looks like a bot token or a bot API URL. */
function scrub(text: string): string {
  return text.replace(BOT_URL_PATTERN, "[redacted-url]").replace(TOKEN_PATTERN, "[redacted]");
}

export function describeTelegramError(error: unknown): TelegramErrorSummary {
  if (error instanceof GrammyError) {
    return {
      kind: "api",
      method: error.method,
      errorCode: error.error_code,
      description: scrub(error.description),
      ...(error.parameters.retry_after !== undefined
        ? { retryAfter: error.parameters.retry_after }
        : {}),
    };
  }
  if (error instanceof HttpError) {
    const method = /'([A-Za-z]+)'/.exec(error.message)?.[1];
    const inner = error.error instanceof Error ? error.error.name : "unknown";
    return { kind: "http", ...(method ? { method } : {}), description: `network error (${inner})` };
  }
  if (error instanceof Error) {
    return { kind: "other", description: scrub(`${error.name}: ${error.message}`) };
  }
  return { kind: "other", description: typeof error };
}

/** True when Telegram rejected the bot token (revoked or invalid). */
export function isTokenRejected(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 401;
}
