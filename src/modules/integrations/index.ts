import { createConversation } from "@grammyjs/conversations";
import type { Queue } from "bullmq";
import type { FastifyInstance } from "fastify";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { SheetsClient } from "../../infrastructure/google/index.js";
import type { LlmClient } from "../../infrastructure/llm/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { JobRegistration, SchedulerRegistration } from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  BotConversationContext,
  MenuSection,
} from "../../infrastructure/telegram/index.js";
import type { Clock } from "../../shared/index.js";
import type {
  BotApiProvider,
  ChannelCardSection,
  ChannelsApi,
  TenantDirectory,
} from "../channels/index.js";
import type { PostsApi, PostsModule } from "../posts/index.js";
import {
  AI_GENERATE_CONVERSATION,
  createAiGenerateConversation,
} from "./handlers/ai-generate-conversation.js";
import { createAiPostMenuContribution, registerAiHandlers } from "./handlers/ai-handlers.js";
import { createCalendarCardSection, registerCalendarMenu } from "./handlers/calendar-menu.js";
import {
  createSheetsConnectConversation,
  registerSheetsMenu,
  SHEETS_CONNECT_CONVERSATION,
  sheetsMenuSection,
} from "./handlers/sheets-menu.js";
import { integrationsJobs } from "./jobs/index.js";
import { registerIcsRoute } from "./routes/ics-route.js";
import {
  createAiAssistantService,
  type AiAssistantService,
} from "./services/ai-assistant-service.js";
import {
  createCalendarFeedService,
  type CalendarFeedService,
} from "./services/calendar-feed-service.js";
import { createLlmQuota } from "./services/llm-quota.js";
import {
  createSheetsService,
  type SheetsService,
  SHEETS_NIGHTLY_JOB,
  SHEETS_NIGHTLY_SCHEDULER_ID,
} from "./services/sheets-service.js";

export type { AiJobData, AiAssistantService } from "./services/ai-assistant-service.js";
export type { SheetsService } from "./services/sheets-service.js";
export { AI_JOB } from "./services/ai-assistant-service.js";

export interface IntegrationsModuleDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly llmClient: LlmClient | undefined;
  readonly sheetsClient: SheetsClient | undefined;
  readonly sheetsServiceAccountEmail: string | undefined;
  readonly integrationsQueue: Queue;
  readonly posts: PostsApi;
  readonly registerPostMenuContribution: PostsModule["registerPostMenuContribution"];
  readonly onScheduleChanged: PostsModule["onScheduleChanged"];
  readonly channels: ChannelsApi;
  readonly tenantDirectory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly llmDailyLimit: number;
  readonly defaultTimezone: string;
  readonly publicBaseUrl: string | undefined;
  readonly clock?: Clock;
}

export interface IntegrationsModule {
  readonly aiAssistant: AiAssistantService;
  readonly calendarFeeds: CalendarFeedService;
  readonly sheets: SheetsService;
  readonly composer: Composer<BotContext>;
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
  readonly menuSections: readonly MenuSection[];
  readonly cardSections: readonly ChannelCardSection[];
  registerRoutes(server: FastifyInstance): void;
}

/** External integrations; Task 48 starts it with the DeepSeek text assistant. */
export function createIntegrationsModule(deps: IntegrationsModuleDeps): IntegrationsModule {
  const logger = deps.logger.child({ module: "integrations" });
  const quota = createLlmQuota({ redis: deps.redis, limit: deps.llmDailyLimit });
  const aiAssistant = createAiAssistantService({
    llmClient: deps.llmClient,
    redis: deps.redis,
    integrationsQueue: deps.integrationsQueue,
    posts: deps.posts,
    channels: deps.channels,
    getBotApi: deps.getBotApi,
    directory: deps.tenantDirectory,
    quota,
    i18n: deps.i18n,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const calendarFeeds = createCalendarFeedService({
    db: deps.db,
    posts: deps.posts,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    i18n: deps.i18n,
    publicBaseUrl: deps.publicBaseUrl,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const calendarMenuDeps = { calendarFeeds, channels: deps.channels };
  const sheets = createSheetsService({
    db: deps.db,
    redis: deps.redis,
    integrationsQueue: deps.integrationsQueue,
    sheetsClient: deps.sheetsClient,
    serviceAccountEmail: deps.sheetsServiceAccountEmail,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    i18n: deps.i18n,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  deps.onScheduleChanged((event) => sheets.markDirty(event));

  deps.registerPostMenuContribution(createAiPostMenuContribution(aiAssistant));

  const composer = new Composer<BotContext>();
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createAiGenerateConversation({ assistant: aiAssistant, i18n: deps.i18n }),
      AI_GENERATE_CONVERSATION,
    ),
  );
  registerAiHandlers(composer, {
    assistant: aiAssistant,
    posts: deps.posts,
    channels: deps.channels,
  });
  registerCalendarMenu(composer, calendarMenuDeps);
  const sheetsMenuDeps = { sheets, channels: deps.channels, i18n: deps.i18n };
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createSheetsConnectConversation(sheetsMenuDeps),
      SHEETS_CONNECT_CONVERSATION,
    ),
  );
  registerSheetsMenu(composer, sheetsMenuDeps);

  const menuSections: MenuSection[] = [
    {
      id: "ai",
      order: 75,
      labelKey: "integrations-menu-ai",
      callback: "ai|0|g",
      async visible(ctx) {
        if (!aiAssistant.isEnabled() || !ctx.tenant) return false;
        return (await deps.channels.listChannelsWithPermission(ctx.tenant, "create")).length > 0;
      },
    },
    sheetsMenuSection(sheetsMenuDeps),
  ];

  logger.debug({ enabled: aiAssistant.isEnabled() }, "integrations module ready");
  return {
    aiAssistant,
    calendarFeeds,
    sheets,
    composer,
    jobs: integrationsJobs({
      assistant: aiAssistant,
      llmClient: deps.llmClient,
      quota,
      redis: deps.redis,
      posts: deps.posts,
      getBotApi: deps.getBotApi,
      directory: deps.tenantDirectory,
      i18n: deps.i18n,
      logger,
      db: deps.db,
      integrationsQueue: deps.integrationsQueue,
      sheetsClient: deps.sheetsClient,
      channels: deps.channels,
    }),
    schedulers: sheets.isEnabled()
      ? [
          {
            queue: "integrations" as const,
            schedulerId: SHEETS_NIGHTLY_SCHEDULER_ID,
            repeat: { pattern: "0 4 * * *", tz: deps.defaultTimezone },
            jobName: SHEETS_NIGHTLY_JOB,
          },
        ]
      : [],
    menuSections,
    cardSections: [createCalendarCardSection(calendarMenuDeps)],
    registerRoutes(server) {
      if (calendarFeeds.isEnabled()) registerIcsRoute(server, { service: calendarFeeds, logger });
    },
  };
}
