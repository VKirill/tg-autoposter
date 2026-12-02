import type { Queue } from "bullmq";
import { createConversation } from "@grammyjs/conversations";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { JobRegistration, SchedulerRegistration } from "../../infrastructure/queue/index.js";
import { createBotRateLimiter } from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  BotConversationContext,
  MenuSection,
} from "../../infrastructure/telegram/index.js";
import { encodeCallbackData, type Clock } from "../../shared/index.js";
import type {
  BotApiProvider,
  ChannelCardSection,
  ChannelsApi,
  TenantDirectory,
} from "../channels/index.js";
import type { PostsApi } from "../posts/index.js";
import {
  registerChatMemberHandler,
  registerPrivateMyChatMember,
} from "./handlers/chat-member-handler.js";
import { registerJoinRequestHandler } from "./handlers/join-request-handler.js";
import { registerJoinSettingsMenu } from "./handlers/join-settings-menu.js";
import { registerPrivateStartHandler } from "./handlers/private-start-handler.js";
import {
  createWelcomeConversation,
  WELCOME_CONVERSATION,
} from "./handlers/welcome-conversation.js";
import {
  BROADCAST_CONVERSATION,
  createBroadcastConversation,
} from "./handlers/broadcast-conversation.js";
import { registerBroadcastMenu } from "./handlers/broadcast-menu.js";
import { audienceJobs } from "./jobs/index.js";
import {
  createJoinRequestService,
  type AudienceNotifier,
  type JoinRequestService,
} from "./services/join-request-service.js";
import {
  createJoinSettingsService,
  type JoinSettingsService,
} from "./services/join-settings-service.js";
import { createSubscriberService, type SubscriberService } from "./services/subscriber-service.js";
import { createBroadcastService, type BroadcastService } from "./services/broadcast-service.js";

export type { AudienceNotifier } from "./services/join-request-service.js";
export type { JoinRequestService } from "./services/join-request-service.js";
export type { JoinSettingsService, JoinSettingsScreen } from "./services/join-settings-service.js";
export type { SubscriberService } from "./services/subscriber-service.js";
export type { BroadcastService } from "./services/broadcast-service.js";
export type { BroadcastJobData } from "./jobs/broadcast-job.js";
export type { BroadcastStatus, SendErrorClass } from "./models/broadcast.js";
export {
  APPROVE_DELAY_PRESETS,
  isWithinWelcomeWindow,
  MAX_WELCOME_MESSAGES,
  planJoinActions,
  WELCOME_DELAY_PRESETS,
  type JoinPlan,
  type JoinPlanInput,
} from "./models/join-flow.js";

export interface AudienceModuleDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly queues: { readonly audience: Queue };
  readonly channels: ChannelsApi;
  readonly posts: PostsApi;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly notifier: AudienceNotifier;
  readonly botApi: BotApiProvider;
  readonly tenantDirectory: TenantDirectory;
  readonly clock?: Clock;
}

export interface AudienceModule {
  readonly joinRequests: JoinRequestService;
  readonly subscribers: SubscriberService;
  readonly joinSettings: JoinSettingsService;
  readonly broadcasts: BroadcastService;
  readonly composer: Composer<BotContext>;
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
  readonly menuSections: readonly MenuSection[];
  readonly cardSection: ChannelCardSection;
}

export function createAudienceModule(deps: AudienceModuleDeps): AudienceModule {
  const logger = deps.logger.child({ module: "audience" });
  const subscribers = createSubscriberService({
    db: deps.db,
    channels: deps.channels,
    logger,
    clock: deps.clock,
  });
  const rateLimiter = createBotRateLimiter({
    redis: deps.redis,
    botRatePerSecond: 25,
    logger,
  });
  const joinRequests = createJoinRequestService({
    db: deps.db,
    redis: deps.redis,
    audienceQueue: deps.queues.audience,
    channels: deps.channels,
    posts: deps.posts,
    subscribers,
    notifier: deps.notifier,
    botApi: deps.botApi,
    i18n: deps.i18n,
    logger,
    clock: deps.clock,
    rateLimiter,
  });
  const joinSettings = createJoinSettingsService({
    db: deps.db,
    channels: deps.channels,
    posts: deps.posts,
    botApi: deps.botApi,
    i18n: deps.i18n,
    logger,
  });
  const broadcasts = createBroadcastService({
    db: deps.db,
    audienceQueue: deps.queues.audience,
    channels: deps.channels,
    posts: deps.posts,
    tenantDirectory: deps.tenantDirectory,
    logger,
    clock: deps.clock,
  });

  const composer = new Composer<BotContext>();
  registerJoinRequestHandler(composer, joinRequests);
  registerChatMemberHandler(composer, { subscribers, channels: deps.channels });
  registerPrivateMyChatMember(composer, { subscribers });
  registerPrivateStartHandler(composer, { subscribers, channels: deps.channels });
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createWelcomeConversation({
        i18n: deps.i18n,
        joinSettings,
        posts: deps.posts,
        logger,
      }),
      WELCOME_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createBroadcastConversation({
        i18n: deps.i18n,
        broadcasts,
        posts: deps.posts,
        logger,
        clock: deps.clock,
      }),
      BROADCAST_CONVERSATION,
    ),
  );
  registerJoinSettingsMenu(composer, { joinSettings, channels: deps.channels });
  registerBroadcastMenu(composer, { broadcasts, channels: deps.channels });

  const cardSection: ChannelCardSection = {
    id: "audience",
    order: 40,
    labelKey: "audience-card-button",
    callbackData: (channelNo) => encodeCallbackData("au", channelNo, "o"),
    async visible(ctx, channelId) {
      if (!ctx.tenant) return false;
      return (await deps.channels.requirePermission(ctx.tenant, channelId, "manage_channel")).ok;
    },
  };

  return {
    joinRequests,
    subscribers,
    joinSettings,
    broadcasts,
    composer,
    jobs: audienceJobs({
      db: deps.db,
      redis: deps.redis,
      audienceQueue: deps.queues.audience,
      channels: deps.channels,
      posts: deps.posts,
      subscribers,
      notifier: deps.notifier,
      botApi: deps.botApi,
      i18n: deps.i18n,
      tenantDirectory: deps.tenantDirectory,
      logger,
      clock: deps.clock,
    }),
    schedulers: [],
    menuSections: [
      {
        id: "broadcasts",
        order: 70,
        labelKey: "audience-menu-broadcasts",
        callback: encodeCallbackData("bc", 0, "l.0"),
        visible: async (ctx) =>
          ctx.tenant !== undefined &&
          (await deps.channels.listChannelsWithPermission(ctx.tenant, "broadcast")).length > 0,
      },
    ],
    cardSection,
  };
}
