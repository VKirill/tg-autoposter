import { DomainError, err, ok, type Result } from "../../../shared/index.js";

export const BOT_STATUSES = ["active", "disabled", "revoked", "error"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

/** Allowed status changes; staying in the same status is not a transition. */
export const BOT_TRANSITIONS: Readonly<Record<BotStatus, readonly BotStatus[]>> = {
  active: ["error", "disabled", "revoked"],
  error: ["active", "disabled", "revoked"],
  revoked: ["active"],
  disabled: ["active"],
};

export function canTransition(from: BotStatus, to: BotStatus): boolean {
  return BOT_TRANSITIONS[from].includes(to);
}

export function checkTransition(from: BotStatus, to: BotStatus): Result<void, DomainError> {
  if (canTransition(from, to)) return ok(undefined);
  return err(new DomainError("bot_invalid_transition", "common-error-generic", { from, to }));
}
