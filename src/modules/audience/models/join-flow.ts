export const WELCOME_WINDOW_MS = 290_000;
export const MAX_WELCOME_MESSAGES = 5;
export const WELCOME_DELAY_PRESETS = [0, 10, 30, 60, 120, 180] as const;
export const APPROVE_DELAY_PRESETS = [0, 30, 60, 300, 3600] as const;
export const WELCOME_SPACING_MS = 1_100;
export const APPROVE_AFTER_WELCOME_MS = 5_000;

export interface JoinPlanInput {
  readonly autoApprove: boolean;
  readonly approveDelaySeconds: number;
  readonly welcomeEnabled: boolean;
  readonly welcomes: readonly { position: number; delaySeconds: number }[];
}

export interface JoinPlan {
  readonly inlineWelcomePosition: number | null;
  readonly welcomeJobs: readonly { position: number; delayMs: number }[];
  readonly approve: { mode: "none" } | { mode: "inline" } | { mode: "delayed"; delayMs: number };
}

/**
 * Decides what the join-request handler sends inline and what becomes a job.
 * Approval always follows the last welcome: Telegram closes `user_chat_id`
 * as soon as the request is approved or declined.
 */
export function planJoinActions(input: JoinPlanInput): JoinPlan {
  const welcomes = input.welcomeEnabled
    ? [...input.welcomes].sort((a, b) => a.position - b.position)
    : [];
  const timed = welcomes.map((welcome, index) => ({
    position: welcome.position,
    delayMs: Math.max(welcome.delaySeconds * 1000, index * WELCOME_SPACING_MS),
  }));

  const first = timed[0];
  const inlineWelcomePosition = first && first.delayMs === 0 ? first.position : null;
  const welcomeJobs = timed.filter((welcome) => welcome.position !== inlineWelcomePosition);

  if (!input.autoApprove) {
    return { inlineWelcomePosition, welcomeJobs, approve: { mode: "none" } };
  }

  const lastWelcomeDelayMs = timed.at(-1)?.delayMs ?? 0;
  const welcomeTailMs = timed.length > 0 ? lastWelcomeDelayMs + APPROVE_AFTER_WELCOME_MS : 0;
  const approveDelayMs = Math.max(input.approveDelaySeconds * 1000, welcomeTailMs);
  return {
    inlineWelcomePosition,
    welcomeJobs,
    approve:
      approveDelayMs === 0 ? { mode: "inline" } : { mode: "delayed", delayMs: approveDelayMs },
  };
}

/** The `user_chat_id` of a join request is reliable only inside Telegram's short window. */
export function isWithinWelcomeWindow(requestedAt: Date, now: Date): boolean {
  const ageMs = now.getTime() - requestedAt.getTime();
  return ageMs >= 0 && ageMs <= WELCOME_WINDOW_MS;
}
