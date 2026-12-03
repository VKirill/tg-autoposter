export type BroadcastStatus = "draft" | "scheduled" | "sending" | "done" | "cancelled" | "failed";
export type SendErrorClass = "blocked" | "unreachable" | "rate_limited" | "failed" | "retry";

export const BROADCAST_PAGE_SIZE = 500;
export const CANCEL_CHECK_EVERY = 100;
export const PROGRESS_STEP_PERCENT = 10;
export const PROGRESS_MIN_INTERVAL_MS = 3_000;
export const INLINE_WAIT_MAX_MS = 2_000;

const TRANSITIONS: Readonly<Record<BroadcastStatus, readonly BroadcastStatus[]>> = {
  draft: ["scheduled", "cancelled"],
  scheduled: ["sending", "cancelled"],
  sending: ["done", "cancelled", "failed"],
  done: [],
  cancelled: [],
  failed: [],
};

export function canTransition(from: BroadcastStatus, to: BroadcastStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export interface ProgressEditInput {
  readonly total: number;
  readonly processed: number;
  readonly lastPercentStep: number;
  readonly lastEditAt: number;
  readonly now: number;
}

export interface ProgressEditDecision {
  readonly edit: boolean;
  readonly percentStep: number;
}

export function shouldEditProgress(input: ProgressEditInput): ProgressEditDecision {
  const percentStep =
    input.total <= 0
      ? 100
      : Math.min(
          100,
          Math.floor((input.processed * 100) / input.total / PROGRESS_STEP_PERCENT) *
            PROGRESS_STEP_PERCENT,
        );
  if (input.processed === input.total) return { edit: true, percentStep };
  const edit =
    percentStep > input.lastPercentStep && input.now - input.lastEditAt >= PROGRESS_MIN_INTERVAL_MS;
  return { edit, percentStep };
}

export interface TelegramSendErrorLike {
  readonly errorCode: number;
  readonly description: string;
  readonly retryAfter?: number;
}

const UNREACHABLE = /chat not found|user not found|PEER_ID_INVALID|user is deactivated/i;

export function classifySendError(error: TelegramSendErrorLike): SendErrorClass {
  if (error.errorCode === 403) return "blocked";
  if (error.errorCode === 429) return "rate_limited";
  if (error.errorCode === 400 && UNREACHABLE.test(error.description)) return "unreachable";
  if (error.errorCode >= 500 && error.errorCode < 600) return "retry";
  return "failed";
}
