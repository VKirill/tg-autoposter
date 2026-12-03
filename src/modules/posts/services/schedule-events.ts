import type { Logger } from "../../../infrastructure/logger/index.js";

export interface ScheduleChangedEvent {
  readonly tenantId: string;
  readonly channelId: string;
  readonly postId: string;
  readonly reason:
    | "scheduled"
    | "rescheduled"
    | "cancelled"
    | "publishing"
    | "published"
    | "failed"
    | "deleted"
    | "kind_changed"
    | "batch"
    | "repeat";
}

export type ScheduleChangedListener = (event: ScheduleChangedEvent) => Promise<void> | void;

export interface ScheduleEvents {
  /** Runs every listener after the emitting database transaction has committed. */
  emit(event: ScheduleChangedEvent): Promise<void>;
  /** Subscribes a listener and returns its unsubscribe function. */
  onScheduleChanged(listener: ScheduleChangedListener): () => void;
}

/** Small typed in-process event bus owned by the posts module. */
export function createScheduleEvents(logger: Logger): ScheduleEvents {
  const listeners = new Set<ScheduleChangedListener>();
  const log = logger.child({ component: "schedule-events" });
  return {
    async emit(event) {
      const results = await Promise.allSettled(
        [...listeners].map((listener) => Promise.resolve().then(() => listener(event))),
      );
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          const listener = [...listeners][index];
          log.warn(
            {
              err: result.reason,
              tenantId: event.tenantId,
              channelId: event.channelId,
              postId: event.postId,
              listener: listener?.name || "anonymous",
            },
            "schedule listener failed",
          );
        }
      }
    },

    onScheduleChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
