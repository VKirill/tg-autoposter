import { DomainError } from "../../../shared/index.js";

/** Expected failures of the tenants module; handlers render `messageKey`. */
export const tenantsErrors = {
  tokenFormat: () => new DomainError("bot_token_invalid_format", "tenants-error-token-format"),
  tokenRejected: () => new DomainError("bot_token_rejected", "tenants-error-token-rejected"),
  alreadyConnected: (params: { username: string }) =>
    new DomainError("bot_already_connected", "tenants-error-bot-already-connected", params),
  tokenMismatch: (params: { username: string }) =>
    new DomainError("bot_token_mismatch", "tenants-error-token-mismatch", params),
  notManaged: () => new DomainError("bot_not_managed", "tenants-error-bot-not-managed"),
  botNotFound: () => new DomainError("bot_not_found", "tenants-error-bot-not-found"),
  forbidden: () => new DomainError("bot_forbidden", "common-error-forbidden"),
  webhookFailed: () => new DomainError("bot_webhook_failed", "tenants-error-webhook-failed"),
  primaryRotation: () =>
    new DomainError("bot_primary_rotation_forbidden", "tenants-updatebot-primary"),
  primaryUnavailable: () =>
    new DomainError("primary_bot_unavailable", "tenants-error-primary-unavailable"),
} as const;
