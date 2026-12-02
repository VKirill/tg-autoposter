import { createConversation } from "@grammyjs/conversations";
import type { Queue } from "bullmq";
import type { FastifyInstance } from "fastify";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { I18n } from "../../infrastructure/i18n/index.js";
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
import { integrationsJobs } from "./jobs/index.js";
import {
  createAiAssistantService,
  type AiAssistantService,
} from "./services/ai-assistant-service.js";
import { createLlmQuota } from "./services/llm-quota.js";

export type { AiJobData, AiAssistantService } from "./services/ai-assistant-service.js";
export { AI_JOB } from "./services/ai-assistant-service.js";

export interface IntegrationsModuleDeps {
  readonly redis: Redis;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly llmClient: LlmClient | undefined;
  readonly integrationsQueue: Queue;
  readonly posts: PostsApi;
  readonly registerPostMenuContribution: PostsModule["registerPostMenuContribution"];
  readonly channels: ChannelsApi;
  readonly tenantDirectory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly llmDailyLimit: number;
  readonly clock?: Clock;
}

export interface IntegrationsModule {
  readonly aiAssistant: AiAssistantService;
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
  ];

  logger.debug({ enabled: aiAssistant.isEnabled() }, "integrations module ready");
  return {
    aiAssistant,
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
    }),
    schedulers: [],
    menuSections,
    cardSections: [],
    registerRoutes(_server) {
      // Tasks 49-52 add public integration routes here.
    },
  };
}
