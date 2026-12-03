import { autoRetry } from "@grammyjs/auto-retry";
import { Api, type ApiClientOptions } from "grammy";

import type { Logger } from "../logger/index.js";
import { describeTelegramError } from "./telegram-errors.js";

export interface ApiFactoryOptions {
  /** `https://api.telegram.org` or a Local Bot API server. */
  readonly apiRoot: string;
  readonly maxRetryAttempts: number;
  readonly maxDelaySeconds: number;
  /**
   * Do not repeat calls that failed on the network: the request may have been
   * delivered. Workers set this so the publish job can mark the post `unknown`.
   */
  readonly rethrowHttpErrors?: boolean;
}

export interface ApiFactory {
  clientOptions(): ApiClientOptions;
  /** Installs auto-retry and call logging on an `Api` (also `bot.api`). */
  configure(api: Api, logger: Logger): void;
  createApi(token: string, logger: Logger): Api;
}

/** The only place that builds Telegram API clients; modules never do. */
export function createApiFactory(options: ApiFactoryOptions): ApiFactory {
  function configure(api: Api, logger: Logger): void {
    api.config.use(
      autoRetry({
        maxRetryAttempts: options.maxRetryAttempts,
        maxDelaySeconds: options.maxDelaySeconds,
        rethrowHttpErrors: options.rethrowHttpErrors ?? false,
      }),
    );
    // Installed last, so it wraps auto-retry and logs once per call. Payloads are never logged.
    api.config.use(async (prev, method, payload, signal) => {
      const started = performance.now();
      try {
        const response = await prev(method, payload, signal);
        const durationMs = Math.round(performance.now() - started);
        if (response.ok) {
          logger.debug({ method, durationMs, ok: true }, "telegram api call");
        } else {
          logger.warn(
            {
              method,
              durationMs,
              kind: "api",
              errorCode: response.error_code,
              description: response.description,
            },
            "telegram api call failed",
          );
        }
        return response;
      } catch (error) {
        logger.warn(
          {
            method,
            durationMs: Math.round(performance.now() - started),
            ...describeTelegramError(error),
          },
          "telegram api call failed",
        );
        throw error;
      }
    });
  }

  return {
    clientOptions: () => ({ apiRoot: options.apiRoot }),
    configure,
    createApi(token, logger) {
      const api = new Api(token, { apiRoot: options.apiRoot });
      configure(api, logger);
      return api;
    },
  };
}
