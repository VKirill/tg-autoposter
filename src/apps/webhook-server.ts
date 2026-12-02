import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../infrastructure/config/index.js";
import { createSecretBox, parseEncryptionKey } from "../infrastructure/crypto/index.js";
import { createDatabase } from "../infrastructure/db/index.js";
import { createHttpServer, startHttpServer } from "../infrastructure/http/index.js";
import { LOCALES_DIR, createI18n, type I18n } from "../infrastructure/i18n/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import { closeRedis, createRedisConnection, pingRedis } from "../infrastructure/queue/index.js";
import {
  createApiFactory,
  createBotRegistry,
  createMenuRegistry,
  createPendingInputStore,
  createPollingManager,
  createUpdateDedupe,
  registerWebhookRoute,
  type BotRegistry,
} from "../infrastructure/telegram/index.js";
import {
  createBotCredentialsProvider,
  createTenantsModule,
  renderMainMenu,
  createWebhookSecretVerifier,
  type TenantsModule,
  type UpdatesTarget,
} from "../modules/tenants/index.js";
import { bootstrapProcess, isMainModule } from "./bootstrap.js";
import { createChannelsModule } from "../modules/channels/index.js";
import { createBotApiProvider } from "./bot-api-provider.js";
import { createBotPipeline } from "./bot-pipeline.js";
import { createTenantDirectory } from "./tenant-directory.js";
import { Lifecycle } from "./lifecycle.js";

export interface WebhookServerApp {
  readonly server: FastifyInstance;
  readonly lifecycle: Lifecycle;
  readonly address: string;
  readonly tenants: TenantsModule;
  readonly registry: BotRegistry;
}

export interface StartOptions {
  readonly exit?: (code: number) => void;
}

/** Where Telegram sends updates, resolved from the config. */
export function updatesTargetOf(config: AppConfig): UpdatesTarget {
  return config.updatesMode === "webhook" && config.publicBaseUrl
    ? { mode: "webhook", publicBaseUrl: config.publicBaseUrl }
    : { mode: "polling" };
}

export async function loadI18n(config: AppConfig, logger: Logger): Promise<I18n> {
  try {
    return await createI18n({
      localesDir: LOCALES_DIR,
      defaultLocale: config.defaultLocale,
      logger,
    });
  } catch (error) {
    logger.error({ err: error }, "i18n load failed");
    throw error;
  }
}

/**
 * Composition root of the webhook server: health endpoints, the primary bot,
 * and every tenant bot through webhooks or long polling.
 */
export async function startWebhookServer(
  config: AppConfig,
  logger: Logger,
  options: StartOptions = {},
): Promise<WebhookServerApp> {
  const lifecycle = new Lifecycle({
    logger,
    timeoutMs: config.shutdownTimeoutMs,
    ...(options.exit ? { exit: options.exit } : {}),
  });

  try {
    const database = createDatabase({ url: config.databaseUrl, logger });
    lifecycle.register("postgres", () => database.close());

    const redis = createRedisConnection({ url: config.redisUrl, logger, role: "queue" });
    lifecycle.register("redis", () => closeRedis(redis));

    const i18n = await loadI18n(config, logger);
    const secretBox = createSecretBox({
      key: parseEncryptionKey(config.encryptionKey),
      ...(config.encryptionKeyPrevious
        ? { previousKey: parseEncryptionKey(config.encryptionKeyPrevious) }
        : {}),
    });
    const apiFactory = createApiFactory({
      apiRoot: config.telegramApiRoot,
      maxRetryAttempts: 3,
      maxDelaySeconds: 5,
    });
    const registry = createBotRegistry({
      provider: createBotCredentialsProvider({ db: database.db, secretBox, logger }),
      apiFactory,
      logger,
    });
    const polling = createPollingManager({ registry, logger });
    lifecycle.register("polling", () => polling.stopAll());

    const pendingInput = createPendingInputStore(redis);
    const menuRegistry = createMenuRegistry();
    const dedupe = createUpdateDedupe(redis, logger);
    const updates = updatesTargetOf(config);

    const tenants = createTenantsModule({
      db: database.db,
      config: {
        hostedMode: config.hostedMode,
        updates,
        botToken: config.botToken,
        adminTelegramIds: config.adminTelegramIds,
        sourceCodeUrl: config.sourceCodeUrl,
        defaultLocale: config.defaultLocale,
        defaultTimezone: config.defaultTimezone,
      },
      secretBox,
      apiFactory,
      registry,
      i18n,
      pendingInput,
      menuRegistry,
      logger,
      ...(updates.mode === "polling"
        ? {
            hooks: {
              // A new token needs a new Bot, so polling restarts after every activation.
              onActivated: async (record) => {
                await polling.stop(record.id);
                await polling.start(record.id);
              },
              onDeactivated: (botId) => polling.stop(botId),
            },
          }
        : {}),
    });

    const channels = createChannelsModule({
      db: database.db,
      redis,
      logger,
      i18n,
      config: { defaultTimezone: config.defaultTimezone },
      getBotApi: createBotApiProvider(registry),
      tenantDirectory: createTenantDirectory(tenants),
      openMainMenu: (ctx) => renderMainMenu(ctx, menuRegistry),
    });
    tenants.registerMemberResolver(channels.api.memberResolver);
    menuRegistry.add(channels.menuSections);

    // Module composers in index.md order: channels first, posts last.
    const pipeline = createBotPipeline({
      i18n,
      logger,
      redis,
      tenants,
      moduleComposers: [channels.composer],
    });
    registry.setInstaller(pipeline.install);

    // Without BOT_TOKEN this only logs WARN `primary bot disabled` and touches nothing.
    const primary = await tenants.instance.ensurePrimaryBot();
    if (primary) await tenants.instance.syncAdmins();

    const server = createHttpServer({
      logger,
      version: config.appVersion,
      exposeErrorDetails: config.nodeEnv === "development",
      readinessChecks: [
        { name: "postgres", check: (timeoutMs) => database.ping(timeoutMs) },
        { name: "redis", check: (timeoutMs) => pingRedis(redis, timeoutMs) },
      ],
    });
    lifecycle.register("http", () => server.close());
    if (updates.mode === "webhook") {
      registerWebhookRoute(server, {
        registry,
        secrets: createWebhookSecretVerifier({ db: database.db }),
        dedupe,
        logger,
      });
    }

    const address = await startHttpServer(server, config.httpHost, config.httpPort);

    let activeBots = 0;
    if (updates.mode === "polling") {
      for (const botId of await tenants.bots.listActiveBotIds()) {
        try {
          await polling.start(botId);
          activeBots += 1;
        } catch (error) {
          logger.error({ err: error, botId }, "polling start failed");
        }
      }
    } else {
      activeBots = (await tenants.bots.listActiveBotIds()).length;
    }
    logger.info({ mode: updates.mode, activeBots }, "bots ready");

    return { server, lifecycle, address, tenants, registry };
  } catch (error) {
    logger.error({ err: error }, "webhook server failed to start");
    await lifecycle.shutdown("startup failed", 1);
    throw error;
  }
}

async function main(): Promise<void> {
  const { config, logger } = bootstrapProcess("webhook-server");
  const app = await startWebhookServer(config, logger, { exit: (code) => process.exit(code) });
  app.lifecycle.installProcessHandlers();
  logger.info({ address: app.address }, "process ready");
}

if (isMainModule(import.meta.url)) {
  main().catch(() => {
    // Already logged and shut down by startWebhookServer.
    process.exit(1);
  });
}
