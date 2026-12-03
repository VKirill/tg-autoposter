import { timingSafeEqual } from "node:crypto";

import type { FastifyInstance } from "fastify";
import type { Update } from "grammy/types";

import { TimeoutError, withTimeout } from "../../shared/index.js";
import type { Logger } from "../logger/index.js";
import type { BotRegistry, WebhookSecretVerifier } from "./bot-registry.js";
import { describeTelegramError } from "./telegram-errors.js";
import type { UpdateDedupe } from "./update-dedupe.js";

export interface WebhookRouteOptions {
  readonly registry: BotRegistry;
  readonly secrets: WebhookSecretVerifier;
  readonly dedupe: UpdateDedupe;
  readonly logger: Logger;
  /** Durable asynchronous processing path; when present the route does not run bot handlers itself. */
  readonly enqueue?: (botId: string, update: Update) => Promise<void>;
  /** Upper bound for one update; slow work belongs in queues (default 8000 ms). */
  readonly handleTimeoutMs?: number;
  /** Adds Server-Timing phase measurements to successful responses. */
  readonly timing?: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SECRET_HEADER = "x-telegram-bot-api-secret-token";

type RejectReason = "bad_path" | "header_mismatch" | "unknown_secret";

function headerMatches(header: unknown, secret: string): boolean {
  if (typeof header !== "string") return false;
  const a = Buffer.from(header, "utf8");
  const b = Buffer.from(secret, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isUpdate(body: unknown): body is Update {
  return (
    typeof body === "object" &&
    body !== null &&
    Number.isInteger((body as { update_id?: unknown }).update_id)
  );
}

/**
 * `POST /webhook/:botId/:secret`: both the path secret (hash in the database)
 * and Telegram's secret header must match. Updates are deduplicated and handled
 * within a timeout; once the secret is valid the answer is 200 so Telegram does
 * not retry. Never logs the secret or the update.
 */
export function registerWebhookRoute(server: FastifyInstance, options: WebhookRouteOptions): void {
  const logger = options.logger.child({ component: "webhook" });
  const timeoutMs = options.handleTimeoutMs ?? 8_000;

  server.post<{ Params: { botId: string; secret: string } }>(
    "/webhook/:botId/:secret",
    async (request, reply) => {
      const { botId, secret } = request.params;
      const reject = (reason: RejectReason) => {
        logger.warn(
          { botId: UUID_PATTERN.test(botId) ? botId : undefined, reason },
          "webhook rejected",
        );
        return reply.status(401).send({ error: "unauthorized" });
      };

      const timingEnabled = options.timing === true;
      const startedAt = performance.now();
      if (!UUID_PATTERN.test(botId) || !SECRET_PATTERN.test(secret)) return reject("bad_path");
      if (!headerMatches(request.headers[SECRET_HEADER], secret)) {
        return reject("header_mismatch");
      }
      if (!(await options.secrets.verify(botId, secret))) return reject("unknown_secret");
      const verifyMs = performance.now() - startedAt;

      const body = request.body;
      if (!isUpdate(body)) return reply.status(400).send({ error: "bad_update" });
      const updateId = body.update_id;

      const dedupeStarted = performance.now();
      if (!(await options.dedupe.isFirst(botId, updateId))) {
        logger.debug({ botId, updateId }, "duplicate update skipped");
        return reply.status(200).send("");
      }
      const dedupeMs = performance.now() - dedupeStarted;

      if (options.enqueue) {
        const enqueueStarted = performance.now();
        try {
          await options.enqueue(botId, body);
        } catch (error) {
          try {
            await options.dedupe.forget(botId, updateId);
          } catch (cleanupError) {
            logger.warn({ botId, updateId, err: cleanupError }, "webhook dedupe cleanup failed");
          }
          logger.error({ botId, updateId, err: error }, "webhook enqueue failed");
          return reply.status(500).send({ error: "enqueue_failed" });
        }
        if (timingEnabled) {
          reply.header(
            "server-timing",
            [
              `verify;dur=${verifyMs.toFixed(1)}`,
              `dedupe;dur=${dedupeMs.toFixed(1)}`,
              `enqueue;dur=${(performance.now() - enqueueStarted).toFixed(1)}`,
            ].join(", "),
          );
        }
        return reply.status(200).send("");
      }

      const registryStarted = performance.now();
      const bot = await options.registry.get(botId);
      const registryMs = performance.now() - registryStarted;
      if (!bot) {
        logger.warn({ botId, updateId }, "webhook for unavailable bot");
        return reply.status(200).send("");
      }

      const started = performance.now();
      try {
        await withTimeout(bot.handleUpdate(body), timeoutMs, "update handling");
        logger.debug(
          { botId, updateId, durationMs: Math.round(performance.now() - started) },
          "update handled",
        );
      } catch (error) {
        if (error instanceof TimeoutError) {
          logger.warn({ botId, updateId, timeoutMs }, "update handling timed out");
        } else {
          logger.error(
            { botId, updateId, ...describeTelegramError(error) },
            "update handling failed",
          );
        }
      }
      if (timingEnabled) {
        reply.header(
          "server-timing",
          [
            `verify;dur=${verifyMs.toFixed(1)}`,
            `dedupe;dur=${dedupeMs.toFixed(1)}`,
            `registry;dur=${registryMs.toFixed(1)}`,
            `handle;dur=${(performance.now() - started).toFixed(1)}`,
          ].join(", "),
        );
      }
      return reply.status(200).send("");
    },
  );
}
