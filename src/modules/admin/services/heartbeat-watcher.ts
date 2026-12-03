import type { Redis } from "ioredis";

import type { Logger } from "../../../infrastructure/logger/index.js";
import { readWorkerHeartbeat } from "../../../infrastructure/queue/index.js";
import { MINUTE_MS, systemClock, type Clock } from "../../../shared/index.js";
import { evaluateHeartbeat, type HeartbeatState } from "../models/alert-rules.js";
import type { AlertService } from "./alert-service.js";

export interface HeartbeatWatcher {
  check(): Promise<void>;
}

export interface HeartbeatWatcherDeps {
  readonly redis: Redis;
  readonly alerts: AlertService;
  readonly logger: Logger;
  readonly clock?: Clock;
}

/** Runs in the webhook-server process and alerts when the worker heartbeat disappears. */
export function createHeartbeatWatcher(deps: HeartbeatWatcherDeps): HeartbeatWatcher {
  const logger = deps.logger.child({ component: "heartbeat-watcher" });
  const clock = deps.clock ?? systemClock;
  let state: HeartbeatState = { missingSince: null, alerted: false };

  return {
    async check() {
      try {
        const heartbeat = await readWorkerHeartbeat(deps.redis);
        const now = clock.nowMs();
        const evaluation = evaluateHeartbeat(state, heartbeat?.at ?? null, now);
        state = evaluation.state;

        if (evaluation.action === "missing") {
          const ageMs = state.missingSince === null ? 0 : now - state.missingSince;
          logger.info({ ageMs }, "worker heartbeat missing");
          await deps.alerts.raise({
            kind: "worker_heartbeat_missing",
            key: "worker",
            severity: "critical",
            params: { minutes: Math.max(1, Math.ceil(ageMs / MINUTE_MS)) },
          });
          return;
        }

        if (evaluation.action === "restored") {
          logger.info(
            { ageMs: heartbeat ? Math.max(0, now - heartbeat.at.getTime()) : 0 },
            "worker heartbeat restored",
          );
          await deps.alerts.raise({
            kind: "worker_heartbeat_restored",
            key: "worker",
            severity: "info",
            params: { version: heartbeat?.version ?? "unknown" },
          });
        }
      } catch (error) {
        logger.warn({ err: error }, "worker heartbeat check failed");
      }
    },
  };
}
