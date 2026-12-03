import { createConversation } from "@grammyjs/conversations";
import type { Queue } from "bullmq";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../infrastructure/db/index.js";
import type { CalendarClient, SheetsClient } from "../../infrastructure/google/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { LlmClient } from "../../infrastructure/llm/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { JobRegistration, SchedulerRegistration } from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  BotConversationContext,
  MenuSection,
  PendingInputStore,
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
import {
  createAiAssistantService,
  type AiAssistantService,
} from "./services/ai-assistant-service.js";
import {
  CALENDAR_NIGHTLY_JOB,
  CALENDAR_NIGHTLY_SCHEDULER_ID,
  createCalendarSyncService,
  type CalendarSyncService,
} from "./services/calendar-sync-service.js";
import { createLlmQuota } from "./services/llm-quota.js";
import {
  createSheetsService,
  type SheetsService,
  SHEETS_NIGHTLY_JOB,
  SHEETS_NIGHTLY_SCHEDULER_ID,
} from "./services/sheets-service.js";

export type { AiJobData, AiAssistantService } from "./services/ai-assistant-service.js";
export type { SheetsService } from "./services/sheets-service.js";
export type { CalendarSyncService } from "./services/calendar-sync-service.js";
export {
  CALENDAR_NIGHTLY_JOB,
  CALENDAR_NIGHTLY_SCHEDULER_ID,
} from "./services/calendar-sync-service.js";
export { SHEETS_NIGHTLY_JOB, SHEETS_NIGHTLY_SCHEDULER_ID } from "./services/sheets-service.js";
export { AI_JOB } from "./services/ai-assistant-service.js";

export interface IntegrationsModuleDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly llmClient: LlmClient | undefined;
  readonly sheetsClient: SheetsClient | undefined;
  readonly calendarClient: CalendarClient | undefined;
  readonly sheetsServiceAccountEmail: string | undefined;
  readonly integrationsQueue: Queue;
  readonly posts: PostsApi;
  readonly registerPostMenuContribution: PostsModule["registerPostMenuContribution"];
  readonly onScheduleChanged: PostsModule["onScheduleChanged"];
  readonly channels: ChannelsApi;
  readonly tenantDirectory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly pendingInput: PendingInputStore;
  readonly llmDailyLimit: number;
  readonly defaultTimezone: string;
  readonly clock?: Clock;
}

export interface IntegrationsModule {
  readonly aiAssistant: AiAssistantService;
  readonly calendar: CalendarSyncService;
  readonly sheets: SheetsService;
  readonly composer: Composer<BotContext>;
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
  readonly menuSections: readonly MenuSection[];
  readonly cardSections: readonly ChannelCardSection[];
}

/** External integrations: AI assistant, Google Sheets and Google Calendar sync. */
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
  const calendar = createCalendarSyncService({
    db: deps.db,
    integrationsQueue: deps.integrationsQueue,
    calendarClient: deps.calendarClient,
    serviceAccountEmail: deps.sheetsServiceAccountEmail,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    i18n: deps.i18n,
    logger,
  });
  const calendarMenuDeps = {
    calendar,
    channels: deps.channels,
    pendingInput: deps.pendingInput,
  };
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
  deps.onScheduleChanged((event) => calendar.onScheduleChanged(event));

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

  const schedulers: SchedulerRegistration[] = [];
  if (sheets.isEnabled()) {
    schedulers.push({
      queue: "integrations" as const,
      schedulerId: SHEETS_NIGHTLY_SCHEDULER_ID,
      repeat: { pattern: "30 3 * * *", tz: deps.defaultTimezone },
      jobName: SHEETS_NIGHTLY_JOB,
    });
  }
  if (calendar.isEnabled()) {
    schedulers.push({
      queue: "integrations" as const,
      schedulerId: CALENDAR_NIGHTLY_SCHEDULER_ID,
      repeat: { pattern: "40 3 * * *", tz: deps.defaultTimezone },
      jobName: CALENDAR_NIGHTLY_JOB,
    });
  }

  logger.debug({ enabled: aiAssistant.isEnabled() }, "integrations module ready");
  return {
    aiAssistant,
    calendar,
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
      calendarClient: deps.calendarClient,
      channels: deps.channels,
    }),
    schedulers,
    menuSections,
    cardSections: [createCalendarCardSection(calendarMenuDeps)],
  };
}
