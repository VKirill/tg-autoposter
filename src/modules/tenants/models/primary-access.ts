export type PrimaryAccessDecision = "admin" | "claim" | "onboarding" | "private";

export interface PrimaryAccessInput {
  readonly hostedMode: boolean;
  readonly adminIds: readonly number[];
  readonly claimedOwnerId: number | null;
  readonly userId: number;
}

/**
 * What `/start` in the primary bot gives a user (index.md, "Supported mode
 * combinations"): listed admins get the menu; hosted mode onboards everyone
 * else; a self-hosted instance with admins is private; without admins the
 * first user claims it.
 */
export function decidePrimaryAccess(input: PrimaryAccessInput): PrimaryAccessDecision {
  if (input.adminIds.includes(input.userId)) return "admin";
  if (input.hostedMode) return "onboarding";
  if (input.adminIds.length > 0) return "private";
  if (input.claimedOwnerId === null) return "claim";
  return input.claimedOwnerId === input.userId ? "admin" : "private";
}
