import { randomUUID } from "node:crypto";

import Fastify, { LogController } from "fastify";
import type {
  FastifyBaseLogger,
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";

import { DomainError } from "../../shared/index.js";
import type { Logger } from "../logger/index.js";
import { redactUrl } from "../logger/index.js";
import { registerHealthRoutes, type ReadinessCheck } from "./health-routes.js";

export interface HttpServerOptions {
  readonly logger: Logger;
  readonly version: string;
  /** Development responses include error messages and stacks; other envs never do. */
  readonly exposeErrorDetails: boolean;
  readonly readinessChecks: readonly ReadinessCheck[];
  readonly readinessTimeoutMs?: number;
}

const HEALTH_PATHS = new Set(["/healthz", "/readyz"]);

function isHealthRequest(request: FastifyRequest): boolean {
  return HEALTH_PATHS.has(request.url.split("?")[0] ?? "");
}

function requestFields(request: FastifyRequest) {
  return { method: request.method, url: redactUrl(request.url) };
}

/**
 * Request logging: one DEBUG line on arrival, one line on completion at INFO
 * (DEBUG for health probes). URLs are redacted (query strings, webhook secrets).
 */
class AppLogController extends LogController {
  override incomingRequest(request: FastifyRequest): void {
    request.log.debug(requestFields(request), "incoming request");
  }

  override requestCompleted(
    error: Error | null | undefined,
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    const fields = {
      ...requestFields(request),
      statusCode: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
    };
    if (error) {
      reply.log.error({ ...fields, err: error }, "request errored");
    } else if (isHealthRequest(request)) {
      reply.log.debug(fields, "request completed");
    } else {
      reply.log.info(fields, "request completed");
    }
  }
}

/**
 * Proxies whose `X-Forwarded-*` headers are trusted: loopback plus private
 * ranges, so Angie's headers still work through the Docker bridge network.
 */
export const TRUSTED_PROXIES = [
  "127.0.0.1",
  "::1",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
] as const;

/** HTTP status for a `DomainError` code: `*_not_found` → 404, `*_forbidden` → 403, else 400. */
export function domainErrorStatus(code: string): 400 | 403 | 404 {
  if (code.endsWith("_not_found")) return 404;
  if (code.endsWith("_forbidden")) return 403;
  return 400;
}

/** Stable snake_case error code for responses; never the raw message. */
function errorCode(error: FastifyError, statusCode: number): string {
  if (statusCode >= 500) return "internal_error";
  if (error.validation) return "validation_error";
  if (typeof error.code === "string" && error.code.startsWith("FST_")) {
    return error.code.slice(4).toLowerCase();
  }
  return "bad_request";
}

export function createHttpServer(options: HttpServerOptions): FastifyInstance {
  const logger = options.logger.child({ component: "http" });

  const server = Fastify({
    // Fastify types its logger as FastifyBaseLogger; the pino instance is compatible at runtime.
    loggerInstance: logger as FastifyBaseLogger,
    logController: new AppLogController({ requestIdLogLabel: "reqId" }),
    genReqId: () => randomUUID(),
    trustProxy: [...TRUSTED_PROXIES],
    return503OnClosing: true,
    bodyLimit: 1024 * 1024,
  });

  server.setErrorHandler((error: FastifyError | DomainError, request, reply) => {
    if (error instanceof DomainError) {
      const statusCode = domainErrorStatus(error.code);
      // Never log `params`: they may hold user ids or names.
      request.log.warn(
        { reqId: request.id, ...requestFields(request), statusCode, code: error.code },
        "request rejected",
      );
      const body: Record<string, unknown> = { error: error.code, messageKey: error.messageKey };
      if (options.exposeErrorDetails) {
        body.message = error.message;
        body.stack = error.stack;
      }
      return reply.status(statusCode).send(body);
    }

    const statusCode =
      typeof error.statusCode === "number" && error.statusCode >= 400 ? error.statusCode : 500;
    const code = errorCode(error, statusCode);
    const fields = { reqId: request.id, ...requestFields(request), statusCode, code };

    if (statusCode >= 500) {
      request.log.error({ ...fields, err: error }, "request failed");
    } else {
      request.log.warn({ ...fields, errorMessage: error.message }, "request rejected");
    }

    const body: Record<string, unknown> = { error: code };
    if (options.exposeErrorDetails) {
      body.message = error.message;
      body.stack = error.stack;
    }
    return reply.status(statusCode).send(body);
  });

  server.setNotFoundHandler((request, reply) => {
    request.log.debug(requestFields(request), "route not found");
    return reply.status(404).send({ error: "not_found" });
  });

  registerHealthRoutes(server, {
    version: options.version,
    checks: options.readinessChecks,
    timeoutMs: options.readinessTimeoutMs ?? 2_000,
    logger,
  });

  return server;
}

export async function startHttpServer(
  server: FastifyInstance,
  host: string,
  port: number,
): Promise<string> {
  const address = await server.listen({ host, port });
  server.log.info({ host, port }, "http server listening");
  return address;
}
