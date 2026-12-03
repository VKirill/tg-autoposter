import { Bot, type Api } from "grammy";
import type { BotFullInfo } from "grammy/types";

import { childLogger, type Logger } from "../logger/index.js";
import type { ApiFactory } from "./api-factory.js";
import type { BotContext, BotRecordView } from "./context.js";
import { BotUnavailableError } from "./errors.js";

/** What the registry needs to build a bot; implemented by the tenants module. */
export interface BotCredentials {
  readonly token: string;
  readonly botInfo: BotFullInfo;
  readonly record: BotRecordView;
}

export interface BotCredentialsProvider {
  /** Null when the bot is unknown or must not run. */
  load(botId: string): Promise<BotCredentials | null>;
}

/** Starts or stops every delivery path of one bot after an admin action. */
export interface BotRuntimeControl {
  detach(botId: string): Promise<void>;
  attach(botId: string): Promise<void>;
}

export interface WebhookSecretVerifier {
  verify(botId: string, secret: string): Promise<boolean>;
}

/** Installs the handler pipeline on a freshly built bot (webhook-server only). */
export type BotInstaller = (bot: Bot<BotContext>, record: BotRecordView) => void;

export interface BotRegistry {
  get(botId: string): Promise<Bot<BotContext> | null>;
  /** Freshly loads for jobs and throws `BotUnavailableError` when the bot must not run. */
  require(botId: string): Promise<Bot<BotContext>>;
  getApi(botId: string): Promise<Api | null>;
  invalidate(botId: string): void;
  setInstaller(installer: BotInstaller): void;
  size(): number;
}

export interface BotRegistryOptions {
  readonly provider: BotCredentialsProvider;
  readonly apiFactory: ApiFactory;
  readonly logger: Logger;
  /** LRU capacity (default 1000 bots). */
  readonly maxSize?: number;
  /** Runs after invalidation so credential-derived caches can drop the same bot. */
  readonly onInvalidate?: (botId: string) => void;
}

/**
 * LRU cache of grammY bots built from stored credentials. Bots get cached
 * `botInfo`, so `init()` never calls `getMe`. Concurrent `get` calls for one
 * bot share a single load. Tokens never leave this function.
 */
export function createBotRegistry(options: BotRegistryOptions): BotRegistry {
  const logger = options.logger.child({ component: "bot-registry" });
  const maxSize = options.maxSize ?? 1_000;
  const cache = new Map<string, Bot<BotContext>>();
  const inFlight = new Map<string, Promise<Bot<BotContext> | null>>();
  let installer: BotInstaller | undefined;
  let loadedAny = false;

  async function build(botId: string): Promise<Bot<BotContext> | null> {
    const credentials = await options.provider.load(botId);
    if (!credentials) {
      logger.debug({ botId }, "bot credentials unavailable");
      return null;
    }
    loadedAny = true;
    const { record } = credentials;
    const bot = new Bot<BotContext>(credentials.token, {
      botInfo: credentials.botInfo,
      client: options.apiFactory.clientOptions(),
    });
    options.apiFactory.configure(
      bot.api,
      childLogger(options.logger, { botId, tenantId: record.tenantId }),
    );
    installer?.(bot, record);
    logger.debug({ botId, kind: record.kind }, "bot loaded");
    return bot;
  }

  async function load(botId: string): Promise<Bot<BotContext> | null> {
    const bot = await build(botId);
    if (!bot) return null;
    cache.set(botId, bot);
    if (cache.size > maxSize) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
        logger.debug({ botId: oldest }, "bot evicted");
      }
    }
    return bot;
  }

  async function get(botId: string): Promise<Bot<BotContext> | null> {
    const cached = cache.get(botId);
    if (cached) {
      // Refresh LRU order.
      cache.delete(botId);
      cache.set(botId, cached);
      return cached;
    }
    const pending = inFlight.get(botId);
    if (pending) return pending;
    const loading = load(botId).finally(() => inFlight.delete(botId));
    inFlight.set(botId, loading);
    return loading;
  }

  return {
    get,
    async require(botId) {
      // Workers must re-check the stored status on every job: an admin action in
      // the webhook process cannot invalidate this process's cache.
      const bot = await build(botId);
      if (!bot) throw new BotUnavailableError(botId);
      return bot;
    },
    async getApi(botId) {
      return (await get(botId))?.api ?? null;
    },
    invalidate(botId) {
      if (cache.delete(botId)) logger.info({ botId }, "bot invalidated");
      options.onInvalidate?.(botId);
    },
    setInstaller(next) {
      if (loadedAny) throw new Error("installer must be set before bots are loaded");
      installer = next;
    },
    size: () => cache.size,
  };
}
