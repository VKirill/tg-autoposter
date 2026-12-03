import { createConversation } from "@grammyjs/conversations";
import type { Queue } from "bullmq";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { SecretBox } from "../../infrastructure/crypto/index.js";
import type { Database } from "../../infrastructure/db/index.js";
import type { CalendarClient, SheetsClient } from "../../infrastructure/google/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { LlmClient } from "../../infrastructure/llm/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import { createNotionReader } from "../../infrastructure/notion/index.js";
import type {
  BotRateLimiter,
  JobRegistration,
  SchedulerRegistration,
} from "../../infrastructure/queue/index.js";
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
import {
  ARCHIVE_CONVERSATION,
  createArchiveConversation,
} from "./handlers/archive-conversation.js";
import { createCalendarCardSection, registerCalendarMenu } from "./handlers/calendar-menu.js";
import {
  createSheetsConnectConversation,
  registerSheetsMenu,
  SHEETS_CONNECT_CONVERSATION,
  sheetsMenuSection,
} from "./handlers/sheets-menu.js";
import { importMenuSection, registerImportMenu } from "./handlers/import-menu.js";
import {
  createNotionPageConversation,
  createNotionTokenConversation,
  NOTION_PAGE_CONVERSATION,
  NOTION_TOKEN_CONVERSATION,
} from "./handlers/notion-conversation.js";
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
import {
  createArchiveImportService,
  type ArchiveImportService,
} from "./services/archive-import-service.js";
import { createLlmQuota } from "./services/llm-quota.js";
import {
  createNotionImportService,
  type NotionImportService,
  type NotionReaderFactory,
} from "./services/notion-import-service.js";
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
export type {
  NotionImportJobData,
  NotionImportService,
  NotionReaderFactory,
} from "./services/notion-import-service.js";
export type {
  ArchiveImportJobData,
  ArchiveImportService,
  ArchiveScanJobData,
} from "./services/archive-import-service.js";
export type { ArchiveImportReport, ExportMessage } from "./models/telegram-export.js";
export { AI_JOB } from "./services/ai-assistant-service.js";
export { NOTION_IMPORT_JOB } from "./services/notion-import-service.js";
export {
  ARCHIVE_CLEANUP_JOB,
  ARCHIVE_IMPORT_JOB,
  ARCHIVE_SCAN_JOB,
} from "./services/archive-import-service.js";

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
  readonly secretBox: SecretBox;
  readonly notionReaderFactory?: NotionReaderFactory;
  readonly posts: PostsApi;
  readonly registerPostMenuContribution: PostsModule["registerPostMenuContribution"];
  readonly onScheduleChanged: PostsModule["onScheduleChanged"];
  readonly channels: ChannelsApi;
  readonly tenantDirectory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly pendingInput: PendingInputStore;
  readonly rateLimiter: BotRateLimiter;
  readonly llmDailyLimit: number;
  readonly defaultTimezone: string;
  readonly publicBaseUrl: string | undefined;
  readonly mediaDir: string;
  readonly clock?: Clock;
}

export interface IntegrationsModule {
  readonly aiAssistant: AiAssistantService;
  readonly calendar: CalendarSyncService;
  readonly sheets: SheetsService;
  readonly notionImport: NotionImportService;
  readonly archiveImport: ArchiveImportService;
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
  const notionReaderFactory =
    deps.notionReaderFactory ?? ((token: string) => createNotionReader(token, { logger }));
  const notionImport = createNotionImportService({
    db: deps.db,
    integrationsQueue: deps.integrationsQueue,
    secretBox: deps.secretBox,
    notionReaderFactory,
    getBotApi: deps.getBotApi,
    directory: deps.tenantDirectory,
    i18n: deps.i18n,
    logger,
  });
  const archiveImport = createArchiveImportService({
    redis: deps.redis,
    integrationsQueue: deps.integrationsQueue,
    getBotApi: deps.getBotApi,
    directory: deps.tenantDirectory,
    i18n: deps.i18n,
    logger,
    mediaDir: deps.mediaDir,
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
  const notionConversationDeps = { notion: notionImport, i18n: deps.i18n, logger };
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createNotionTokenConversation(notionConversationDeps),
      NOTION_TOKEN_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createNotionPageConversation(notionConversationDeps),
      NOTION_PAGE_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createArchiveConversation({ archive: archiveImport, i18n: deps.i18n }),
      ARCHIVE_CONVERSATION,
    ),
  );
  const importMenuDeps = { notion: notionImport, archive: archiveImport, channels: deps.channels };
  registerImportMenu(composer, importMenuDeps);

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
    importMenuSection(importMenuDeps),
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
    notionImport,
    archiveImport,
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
      secretBox: deps.secretBox,
      notionReaderFactory,
      rateLimiter: deps.rateLimiter,
      mediaDir: deps.mediaDir,
    }),
    schedulers,
    menuSections,
    cardSections: [createCalendarCardSection(calendarMenuDeps)],
  };
}
