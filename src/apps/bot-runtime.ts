import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { AppConfig, GoogleServiceAccount } from "../infrastructure/config/index.js";
import type { SecretBox, SignedTokenCodec } from "../infrastructure/crypto/index.js";
import type { Database } from "../infrastructure/db/index.js";
import {
  createGoogleCalendarClient,
  createGoogleSheetsClient,
  type CalendarClient,
  type SheetsClient,
} from "../infrastructure/google/index.js";
import type { I18n } from "../infrastructure/i18n/index.js";
import { createDeepSeekClient } from "../infrastructure/llm/index.js";
import type { Logger } from "../infrastructure/logger/index.js";
import type { MtprotoViews } from "../infrastructure/mtproto/index.js";
import { mediaFileLimits, type MediaFileLimits } from "../infrastructure/media/index.js";
import {
  QUEUE_NAMES,
  createBotRateLimiter,
  type QueueName,
} from "../infrastructure/queue/index.js";
import {
  createMenuRegistry,
  createPendingInputStore,
  type ApiFactory,
  type BotRegistry,
  type BotRuntimeControl,
  type PollingManager,
} from "../infrastructure/telegram/index.js";
import type { Clock } from "../shared/index.js";
import { createAdminModule } from "../modules/admin/index.js";
import { createAnalyticsModule } from "../modules/analytics/index.js";
import { createAudienceModule, type AudienceNotifier } from "../modules/audience/index.js";
import { createChannelsModule } from "../modules/channels/index.js";
import {
  createIntegrationsModule,
  type NotionReaderFactory,
} from "../modules/integrations/index.js";
import { createMediaModule } from "../modules/media/index.js";
import { createPostsModule } from "../modules/posts/index.js";
import {
  createTemplatesModule,
  disabledAiShortener,
  type AiShortener,
} from "../modules/templates/index.js";
import {
  createTenantsModule,
  renderMainMenu,
  type BotService,
  type UpdatesTarget,
  type WebhookHealthSummary,
} from "../modules/tenants/index.js";
import { createBotApiProvider } from "./bot-api-provider.js";
import { createBotPipeline } from "./bot-pipeline.js";
import { createTenantDirectory } from "./tenant-directory.js";

export interface BotRuntimeControlDeps {
  readonly registry: BotRegistry;
  readonly botService: BotService;
  readonly updatesMode: "webhook" | "polling";
  readonly polling?: PollingManager;
  readonly logger: Logger;
}

/**
 * Applies an admin enable/disable decision to the running bots. Token handling
 * stays inside the tenants bot service; this composition only sequences the
 * Telegram call, the polling manager and the registry cache.
 */
export function createBotRuntimeControl(deps: BotRuntimeControlDeps): BotRuntimeControl {
  const log = deps.logger.child({ component: "bot-runtime" });

  function polling(): PollingManager {
    if (!deps.polling) throw new Error("polling runtime is unavailable in this process");
    return deps.polling;
  }

  return {
    async detach(botId) {
      try {
        if (deps.updatesMode === "polling") {
          await polling().stop(botId);
        } else {
          const api = await deps.botService.getApiForRuntime(botId);
          if (!api) throw new Error("bot runtime api unavailable");
          await api.deleteWebhook({ drop_pending_updates: false });
          log.info({ botId }, "bot webhook detached");
        }
      } finally {
        // Even when Telegram detachment fails, the disabled row must not keep
        // serving updates through this process's cached bot instance.
        deps.registry.invalidate(botId);
      }
    },

    async attach(botId) {
      deps.registry.invalidate(botId);
      if (deps.updatesMode === "polling") {
        await polling().start(botId);
      } else {
        await deps.botService.registerRuntimeUpdates(botId);
        deps.registry.invalidate(botId);
        log.info({ botId }, "bot webhook attached");
      }
    },
  };
}

export interface BotRuntimeOverrides {
  readonly aiShortener?: AiShortener;
  readonly mediaFileLimits?: MediaFileLimits;
  readonly sheetsClient?: SheetsClient;
  readonly sheetsClientFactory?: (sa: GoogleServiceAccount) => SheetsClient;
  readonly calendarClientFactory?: (sa: GoogleServiceAccount) => CalendarClient;
  readonly views?: MtprotoViews | null;
  readonly notionReaderFactory?: NotionReaderFactory;
}

export interface ComposeBotRuntimeDeps {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly db: Database;
  /** Producer connection shared by module state, conversation storage and BullMQ queues. */
  readonly redis: Redis;
  readonly i18n: I18n;
  readonly apiFactory: ApiFactory;
  readonly registry: BotRegistry;
  readonly secretBox: SecretBox;
  readonly mediaPreviewCodec: SignedTokenCodec;
  readonly updates: UpdatesTarget;
  /** Creates a producer queue once and registers its close hook in the calling process. */
  readonly producer: (name: QueueName) => Queue;
  /** Present only in the process that owns polling mode. */
  readonly polling?: PollingManager;
  /** Job processors require a runnable bot; interactive webhook handling tolerates null. */
  readonly requireBot?: boolean;
  readonly views?: MtprotoViews | null;
  readonly overrides?: BotRuntimeOverrides;
  readonly clock?: Clock;
  readonly onWebhookHealthSummary?: (summary: WebhookHealthSummary) => Promise<void>;
}

/**
 * The single bot runtime composition used by both processes. Interactive
 * updates and queue jobs therefore see the same modules, menus, card sections,
 * member resolver and middleware pipeline.
 */
export function composeBotRuntime(deps: ComposeBotRuntimeDeps) {
  const { config, db, redis, i18n, logger } = deps;
  const menuRegistry = createMenuRegistry();
  const pendingInput = createPendingInputStore(redis);
  const runtimeRef: { current: BotRuntimeControl | undefined } = { current: undefined };
  const tenants = createTenantsModule({
    db,
    config: {
      hostedMode: config.hostedMode,
      updates: deps.updates,
      botToken: config.botToken,
      adminTelegramIds: config.adminTelegramIds,
      sourceCodeUrl: config.sourceCodeUrl,
      supportUrl: config.supportUrl,
      updatesChannelUrl: config.updatesChannelUrl,
      defaultLocale: config.defaultLocale,
      defaultTimezone: config.defaultTimezone,
    },
    secretBox: deps.secretBox,
    apiFactory: deps.apiFactory,
    registry: deps.registry,
    i18n,
    pendingInput,
    menuRegistry,
    ...(deps.polling && deps.updates.mode === "polling"
      ? {
          hooks: {
            // A new token needs a new Bot, so polling restarts after every activation.
            onActivated: async (record: { id: string }) => {
              await deps.polling?.stop(record.id);
              await deps.polling?.start(record.id);
            },
            onDeactivated: (botId: string) => deps.polling?.stop(botId) ?? Promise.resolve(),
          },
        }
      : {}),
    runtime: () => runtimeRef.current,
    ...(deps.onWebhookHealthSummary ? { onWebhookHealthSummary: deps.onWebhookHealthSummary } : {}),
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  runtimeRef.current = createBotRuntimeControl({
    registry: deps.registry,
    botService: tenants.bots,
    updatesMode: deps.updates.mode,
    ...(deps.polling ? { polling: deps.polling } : {}),
    logger,
  });

  const getBotApi = createBotApiProvider(deps.registry, { requireBot: deps.requireBot === true });
  const tenantDirectory = createTenantDirectory(tenants);
  const channels = createChannelsModule({
    db,
    redis,
    pendingInput,
    logger,
    i18n,
    config: { defaultTimezone: config.defaultTimezone },
    getBotApi,
    tenantDirectory,
    openMainMenu: (ctx) => renderMainMenu(ctx, menuRegistry),
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  tenants.registerMemberResolver(channels.api.memberResolver);
  menuRegistry.add(channels.menuSections);

  const queues = {
    [QUEUE_NAMES.system]: deps.producer(QUEUE_NAMES.system),
    [QUEUE_NAMES.webhook]: deps.producer(QUEUE_NAMES.webhook),
    [QUEUE_NAMES.publish]: deps.producer(QUEUE_NAMES.publish),
    [QUEUE_NAMES.postLifecycle]: deps.producer(QUEUE_NAMES.postLifecycle),
    [QUEUE_NAMES.media]: deps.producer(QUEUE_NAMES.media),
    [QUEUE_NAMES.stats]: deps.producer(QUEUE_NAMES.stats),
    [QUEUE_NAMES.audience]: deps.producer(QUEUE_NAMES.audience),
    [QUEUE_NAMES.integrations]: deps.producer(QUEUE_NAMES.integrations),
    [QUEUE_NAMES.notifications]: deps.producer(QUEUE_NAMES.notifications),
    [QUEUE_NAMES.maintenance]: deps.producer(QUEUE_NAMES.maintenance),
  };
  const rateLimiter = createBotRateLimiter({
    redis,
    botRatePerSecond: config.botSendRatePerSecond,
    logger,
  });
  const aiShortenerRef = { current: disabledAiShortener };
  const forwardingAiShortener: AiShortener = {
    get enabled() {
      return aiShortenerRef.current.enabled;
    },
    shorten: (request) => aiShortenerRef.current.shorten(request),
  };
  const posts = createPostsModule({
    db,
    redis,
    logger,
    i18n,
    queues: {
      publish: queues[QUEUE_NAMES.publish],
      postLifecycle: queues[QUEUE_NAMES.postLifecycle],
    },
    channels: channels.api,
    tenantDirectory,
    getBotApi,
    rateLimiter,
    openMainMenu: (ctx) => renderMainMenu(ctx, menuRegistry),
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const templates = createTemplatesModule({
    db,
    logger,
    i18n,
    defaultLocale: config.defaultLocale,
    posts: posts.api,
    channels: channels.api,
    tenantDirectory,
    getBotApi,
    rateLimiter,
    postLifecycleQueue: queues[QUEUE_NAMES.postLifecycle],
    mediaQueue: queues[QUEUE_NAMES.media],
    integrationsQueue: queues[QUEUE_NAMES.integrations],
    publicBaseUrl: config.publicBaseUrl,
    mediaDir: config.mediaDir,
    richMessagesEnabled: config.richMessagesEnabled,
    mediaPreviewCodec: deps.mediaPreviewCodec,
    aiShortener: deps.overrides?.aiShortener ?? forwardingAiShortener,
    apiRoot: config.telegramApiRoot,
    registerChannelCardSection: channels.registerChannelCardSection,
  });
  posts.registerRenderHooks(templates.renderHooks);

  const analytics = createAnalyticsModule({
    db,
    logger,
    i18n,
    channels: channels.api,
    posts: posts.api,
    tenantDirectory,
    templates,
    views: deps.views ?? null,
    viewsEnabled: config.mtprotoEnabled,
    publicBaseUrl: config.publicBaseUrl,
    statsQueue: queues[QUEUE_NAMES.stats],
    notificationsQueue: queues[QUEUE_NAMES.notifications],
    defaultTimezone: config.defaultTimezone,
    getBotApi,
    rateLimiter,
    renderPostCard: (ctx, tenant, postNumber) => posts.renderPostCard(ctx, tenant, postNumber),
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  posts.registerPublishGate(analytics.publishGates[0]);
  for (const transformer of analytics.contentTransformers) {
    posts.registerContentTransformer(transformer);
  }
  posts.registerPostMenuContribution(analytics.menuContribution);
  menuRegistry.add(analytics.menuSections);
  if (analytics.publishedListener) posts.registerPublishedListener(analytics.publishedListener);

  const media = createMediaModule({
    db,
    logger,
    config: { mediaDir: config.mediaDir },
    fileLimits: deps.overrides?.mediaFileLimits ?? mediaFileLimits(config.telegramApiRoot),
    mediaQueue: queues[QUEUE_NAMES.media],
    rateLimiter,
    getBotApi,
    posts,
    templates,
    channels,
    i18n,
    getUserLocale: (telegramUserId) => tenantDirectory.getUserLocale(telegramUserId),
    notifyUser: async (n) => {
      await channels.api.notifyUsers(
        n.botId,
        [n.telegramUserId],
        n.key,
        n.params,
        n.buttons ? { reply_markup: { inline_keyboard: n.buttons } } : undefined,
      );
    },
  });
  posts.registerPublishGate(media.publishGate);
  posts.registerContentTransformer(media.contentTransformer);
  posts.registerPostMenuContribution(media.menuContribution);
  menuRegistry.add(posts.menuSections);

  // Rights warnings reach tenant admins through the channels notifier.
  const audienceNotifier: AudienceNotifier = {
    async notifyChannelManagers(tenantId, channelId, messageKey, params) {
      const channel = await channels.api.getChannel({ tenantId }, channelId);
      if (!channel) return;
      await channels.api.notifyTenantAdmins(tenantId, channel.botId, messageKey, params);
    },
  };
  const audience = createAudienceModule({
    db,
    redis,
    queues: { audience: queues[QUEUE_NAMES.audience] },
    channels: channels.api,
    posts: posts.api,
    i18n,
    logger,
    notifier: audienceNotifier,
    botApi: getBotApi,
    tenantDirectory,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  channels.registerChannelCardSection(audience.cardSection);
  menuRegistry.add(audience.menuSections);

  const llmClient = config.llmApiKey
    ? createDeepSeekClient({
        apiKey: config.llmApiKey,
        baseUrl: config.llmBaseUrl,
        model: config.llmModel,
        logger,
      })
    : undefined;
  const serviceAccount = config.googleServiceAccount;
  const sheetsClient = serviceAccount
    ? (deps.overrides?.sheetsClientFactory?.(serviceAccount) ??
      deps.overrides?.sheetsClient ??
      createGoogleSheetsClient({ ...serviceAccount, logger }))
    : undefined;
  const calendarClient = serviceAccount
    ? (deps.overrides?.calendarClientFactory?.(serviceAccount) ??
      createGoogleCalendarClient({ ...serviceAccount, logger }))
    : undefined;
  const integrations = createIntegrationsModule({
    db,
    redis,
    logger,
    i18n,
    llmClient,
    sheetsClient,
    calendarClient,
    sheetsServiceAccountEmail: serviceAccount?.clientEmail,
    integrationsQueue: queues[QUEUE_NAMES.integrations],
    posts: posts.api,
    registerPostMenuContribution: posts.registerPostMenuContribution,
    onScheduleChanged: posts.onScheduleChanged,
    channels: channels.api,
    tenantDirectory,
    getBotApi,
    rateLimiter,
    secretBox: deps.secretBox,
    notionReaderFactory: deps.overrides?.notionReaderFactory,
    llmDailyLimit: config.llmDailyLimit,
    defaultTimezone: config.defaultTimezone,
    pendingInput,
    publicBaseUrl: config.publicBaseUrl,
    mediaDir: config.mediaDir,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  aiShortenerRef.current = integrations.aiAssistant.asShortener();
  for (const section of integrations.cardSections) channels.registerChannelCardSection(section);
  menuRegistry.add(integrations.menuSections);

  const admin = createAdminModule({
    db,
    redis,
    logger,
    config,
    i18n,
    queues,
    tenants,
    channels,
    posts,
    registry: deps.registry,
    rateLimiter,
    ...(runtimeRef.current ? { runtime: runtimeRef.current } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  menuRegistry.add(admin.menuSections);

  // Module composers in index.md order: channels first, posts last.
  const pipeline = createBotPipeline({
    i18n,
    logger,
    redis,
    tenants,
    publicComposers: [templates.publicComposer],
    moduleComposers: [
      channels.composer,
      templates.composer,
      media.composer,
      audience.composer,
      analytics.composer,
      integrations.composer,
      admin.composer,
      posts.composer,
    ],
    resetWaitingStates: async (ctx) => {
      const userId = ctx.from?.id;
      if (userId === undefined) return false;
      const botId = ctx.botRecord.id;
      const pending = await pendingInput.peek(botId, userId);
      await pendingInput.clear(botId, userId);
      const clearedCapture = await posts.api.clearCaptureInput(botId, userId);
      const clearedAnnouncement = await admin.clearAnnouncementWait(botId, userId);
      return {
        cleared: pending !== null || clearedCapture || clearedAnnouncement,
        removeReplyKeyboard: pending?.kind === "add-channel",
      };
    },
    openMainMenu: async (ctx, options) => {
      if (!ctx.tenant && ctx.from) {
        const tenant = await tenants.access.resolveTenantContext(ctx.botRecord, ctx.from.id);
        if (!tenant) return;
        ctx.tenant = tenant;
      }
      if (!ctx.tenant) return;
      await renderMainMenu(ctx, menuRegistry, options);
    },
  });
  deps.registry.setInstaller(pipeline.install);

  const jobs = [
    ...tenants.jobs,
    ...channels.jobs,
    ...templates.jobs,
    ...media.jobs,
    ...audience.jobs,
    ...analytics.jobs,
    ...integrations.jobs,
    ...admin.jobs,
    ...posts.jobs,
  ];
  const schedulers = [
    ...tenants.schedulers,
    ...channels.schedulers,
    ...templates.schedulers,
    ...analytics.schedulers,
    ...integrations.schedulers,
    ...admin.schedulers,
    ...posts.schedulers,
  ];

  return {
    tenants,
    channels,
    posts,
    templates,
    analytics,
    media,
    audience,
    integrations,
    admin,
    menuRegistry,
    pendingInput,
    tenantDirectory,
    getBotApi,
    rateLimiter,
    queues,
    pipeline,
    jobs,
    schedulers,
    runtime: runtimeRef.current,
  };
}
