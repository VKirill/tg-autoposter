/** A Telegram send failure reduced to what the publish job needs. */
export type TelegramFailureInput =
  | { readonly kind: "api"; readonly errorCode: number; readonly description: string }
  | { readonly kind: "network" };

export type TelegramFailureCode =
  | "bot_forbidden"
  | "rights_missing"
  | "chat_not_found"
  | "topic_unavailable"
  | "media_unavailable"
  | "bad_request"
  | "rate_limited"
  | "telegram_unavailable"
  | "network_error";

export interface TelegramFailure {
  /** `fail` = final, `retry` = Telegram answered and nothing was posted, `unknown` = maybe posted. */
  readonly action: "fail" | "retry" | "unknown";
  readonly code: TelegramFailureCode;
}

const RIGHTS =
  /not enough rights|need administrator rights|have no rights|CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED/i;
const CHAT_NOT_FOUND = /chat not found/i;
const TOPIC = /message thread not found|TOPIC_CLOSED|TOPIC_DELETED/i;
const MEDIA =
  /wrong file identifier|wrong remote file|file reference|failed to get HTTP URL content/i;

/** Decides whether a failed send is final, retryable or of unknown outcome. */
export function classifyTelegramError(input: TelegramFailureInput): TelegramFailure {
  if (input.kind === "network") return { action: "unknown", code: "network_error" };
  const { errorCode, description } = input;
  if (errorCode === 403) return { action: "fail", code: "bot_forbidden" };
  if (errorCode === 429) return { action: "retry", code: "rate_limited" };
  if (errorCode >= 500) return { action: "retry", code: "telegram_unavailable" };
  if (RIGHTS.test(description)) return { action: "fail", code: "rights_missing" };
  if (CHAT_NOT_FOUND.test(description)) return { action: "fail", code: "chat_not_found" };
  if (TOPIC.test(description)) return { action: "fail", code: "topic_unavailable" };
  if (MEDIA.test(description)) return { action: "fail", code: "media_unavailable" };
  return { action: "fail", code: "bad_request" };
}
