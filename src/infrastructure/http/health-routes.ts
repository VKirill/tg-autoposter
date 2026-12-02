import type { FastifyInstance } from "fastify";

import { withTimeout } from "../../shared/index.js";
import type { Logger } from "../logger/index.js";

/** A dependency probed by `/readyz`, e.g. Postgres or Redis. */
export interface ReadinessCheck {
  readonly name: string;
  check(timeoutMs: number): Promise<void>;
}

export type DependencyStatus = "ok" | "error";

export interface HealthRoutesOptions {
  readonly version: string;
  readonly checks: readonly ReadinessCheck[];
  readonly timeoutMs: number;
  readonly logger: Logger;
}

export async function runReadinessChecks(
  checks: readonly ReadinessCheck[],
  timeoutMs: number,
  logger: Logger,
): Promise<{ ready: boolean; checks: Record<string, DependencyStatus> }> {
  const results = await Promise.all(
    checks.map(async (dependency) => {
      try {
        // The outer timeout also covers checks that ignore their own timeout.
        await withTimeout(dependency.check(timeoutMs), timeoutMs, `${dependency.name} readiness`);
        return [dependency.name, "ok"] as const;
      } catch (error) {
        logger.warn({ dependency: dependency.name, err: error }, "readiness check failed");
        return [dependency.name, "error"] as const;
      }
    }),
  );

  return {
    ready: results.every(([, status]) => status === "ok"),
    checks: Object.fromEntries(results),
  };
}

export function registerHealthRoutes(server: FastifyInstance, options: HealthRoutesOptions): void {
  /** Liveness: the process is up and serving HTTP. */
  server.get("/healthz", async () => ({ status: "ok", version: options.version }));

  /** Readiness: every dependency answers within the timeout; 503 otherwise. */
  server.get("/readyz", async (_request, reply) => {
    const result = await runReadinessChecks(options.checks, options.timeoutMs, options.logger);
    return reply.status(result.ready ? 200 : 503).send({
      status: result.ready ? "ok" : "unavailable",
      version: options.version,
      checks: result.checks,
    });
  });
}
