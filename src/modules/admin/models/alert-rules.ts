import { MINUTE_MS } from "../../../shared/index.js";

export interface BacklogState {
  readonly since: number | null;
  readonly alerted: boolean;
}

export interface HeartbeatState {
  readonly missingSince: number | null;
  readonly alerted: boolean;
}

export type BacklogEvaluation = {
  readonly state: BacklogState;
  readonly action: "none" | "alert" | "resolve";
};

export type HeartbeatEvaluation = {
  readonly state: HeartbeatState;
  readonly action: "none" | "missing" | "restored";
};

const BACKLOG_THRESHOLD = 1_000;
const BACKLOG_DURATION_MS = 10 * MINUTE_MS;
const HEARTBEAT_STALE_MS = 90_000;
const HEARTBEAT_MISSING_MS = 120_000;
const SAFE_CODE = /^[a-z0-9_]+$/;
const SAFE_ERROR_NAME = /^[A-Za-z0-9_]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/**
 * Reduces an error to a stable, content-free reason code for aggregation.
 * Messages never become part of the code: they can contain user content.
 */
export function classifyFailure(error: unknown): string {
  if (isRecord(error)) {
    if (error.name === "GrammyError" && typeof error.error_code === "number") {
      return `tg_${error.error_code}`;
    }
    if (error.name === "HttpError") return "tg_network";
    if (typeof error.code === "string" && SAFE_CODE.test(error.code)) return error.code;
    if (error.name === "UnrecoverableError") {
      const message = typeof error.message === "string" ? error.message : "";
      return SAFE_CODE.test(message) ? message : "unrecoverable";
    }
    if (error.name === "TimeoutError") return "timeout";
    if (typeof error.name === "string" && SAFE_ERROR_NAME.test(error.name)) return error.name;
  }
  return "Error";
}

/** Backs off until a queue stays above 1000 waiting jobs for ten minutes. */
export function evaluateBacklog(
  state: BacklogState,
  waiting: number,
  now: number,
): BacklogEvaluation {
  if (waiting <= BACKLOG_THRESHOLD) {
    const next: BacklogState = { since: null, alerted: false };
    return { state: next, action: state.alerted ? "resolve" : "none" };
  }

  const since = state.since ?? now;
  if (!state.alerted && now - since >= BACKLOG_DURATION_MS) {
    return { state: { since, alerted: true }, action: "alert" };
  }
  return { state: { since, alerted: state.alerted }, action: "none" };
}

/**
 * Watches the worker heartbeat. A stale key counts silence from its timestamp;
 * a completely absent key counts from the first watch that saw it absent.
 */
export function evaluateHeartbeat(
  state: HeartbeatState,
  heartbeatAt: Date | null,
  now: number,
): HeartbeatEvaluation {
  const fresh = heartbeatAt !== null && now - heartbeatAt.getTime() <= HEARTBEAT_STALE_MS;
  if (fresh) {
    const next: HeartbeatState = { missingSince: null, alerted: false };
    return { state: next, action: state.alerted ? "restored" : "none" };
  }

  const missingSince = state.missingSince ?? heartbeatAt?.getTime() ?? now;
  if (!state.alerted && now - missingSince >= HEARTBEAT_MISSING_MS) {
    return { state: { missingSince, alerted: true }, action: "missing" };
  }
  return { state: { missingSince, alerted: state.alerted }, action: "none" };
}
