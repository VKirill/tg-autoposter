import { HOUR_MS } from "../../../shared/index.js";
import type { BotStatus } from "./bot.js";

export type WebhookHealthAction = "ok" | "record" | "escalate" | "clear" | "url_mismatch";

export interface WebhookHealthInput {
  readonly status: BotStatus;
  readonly storedError: string | null;
  readonly storedErrorAt: Date | null;
  readonly info: {
    readonly url: string;
    readonly lastErrorMessage?: string;
    /** Unix seconds, as Telegram reports it. */
    readonly lastErrorDate?: number;
  };
  readonly expectedUrlPrefix: string;
  readonly now: Date;
}

/** Telegram keeps undelivered updates for 24 h; an error older than 2 h is history. */
export const CURRENT_ERROR_MS = 2 * HOUR_MS;
export const ESCALATE_AFTER_MS = 24 * HOUR_MS;

/** Errors set by our own checks; only a new token clears them. */
const STICKY_ERRORS = new Set(["webhook_url_changed", "token_revoked"]);

/**
 * Decides what the hourly health check does with one bot, from its stored
 * status and Telegram's `getWebhookInfo`.
 */
export function evaluateWebhookHealth(input: WebhookHealthInput): {
  action: WebhookHealthAction;
  error?: string;
} {
  if (!input.info.url.startsWith(input.expectedUrlPrefix)) return { action: "url_mismatch" };

  const { lastErrorMessage, lastErrorDate } = input.info;
  const nowMs = input.now.getTime();
  const current =
    lastErrorMessage !== undefined &&
    lastErrorMessage !== "" &&
    lastErrorDate !== undefined &&
    nowMs - lastErrorDate * 1000 < CURRENT_ERROR_MS;

  if (!current) {
    const sticky = input.storedError !== null && STICKY_ERRORS.has(input.storedError);
    if (sticky) return { action: "ok" };
    return input.status === "error" || input.storedError !== null
      ? { action: "clear" }
      : { action: "ok" };
  }

  if (input.storedError !== lastErrorMessage) return { action: "record", error: lastErrorMessage };
  if (
    input.status === "active" &&
    input.storedErrorAt !== null &&
    nowMs - input.storedErrorAt.getTime() > ESCALATE_AFTER_MS
  ) {
    return { action: "escalate", error: lastErrorMessage };
  }
  return { action: "ok" };
}
