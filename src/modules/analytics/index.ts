import { createConversation } from "@grammyjs/conversations";
import type { Queue } from "bullmq";
import type { FastifyInstance } from "fastify";
import { Composer } from "grammy";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { MtprotoViews } from "../../infrastructure/mtproto/index.js";
import type {
  BotRateLimiter,
  JobRegistration,
  SchedulerRegistration,
} from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  BotConversationContext,
  MenuSection,
} from "../../infrastructure/telegram/index.js";
import type { Clock, TenantContext } from "../../shared/index.js";
import type { BotApiProvider, ChannelsApi, TenantDirectory } from "../channels/index.js";
import type { PostPublishedListener, PostsApi } from "../posts/index.js";
import type { TemplatesModule } from "../templates/index.js";
import { AD_DEAL_CONVERSATION, createAdDealConversation } from "./handlers/ad-deal-conversation.js";
import { createAdPostMenuContribution, registerAdPostMenu } from "./handlers/ad-post-menu.js";
import {
  ADVERTISER_CREATE_CONVERSATION,
  ADVERTISER_EDIT_CONVERSATION,
  createAdvertiserCreateConversation,
  createAdvertiserEditConversation,
  registerAdvertisersMenu,
} from "./handlers/advertisers-menu.js";
import {
  createLabelTemplateConversation,
  LABEL_TEMPLATE_CONVERSATION,
  registerMarkingSettings,
} from "./handlers/marking-settings.js";
import { createAdDealService, type AdDealService } from "./services/ad-deal-service.js";
import { createAdvertiserService, type AdvertiserService } from "./services/advertiser-service.js";
import { createClickTrackingService } from "./services/click-tracking-service.js";
import { createPostPublishedStatsListener } from "./services/stats-service.js";
import {
  createMemberSnapshotJob,
  createMemberSnapshotsFanout,
  memberSnapshotsScheduler,
} from "./jobs/member-snapshots-job.js";
import { createPostStatsJob } from "./jobs/post-stats-job.js";
import { registerClickRedirectRoute } from "./routes/click-redirect.js";
import { registerStatsMenu } from "./handlers/stats-menu.js";
import {
  createFinanceEntryConversation,
  FINANCE_ENTRY_CONVERSATION,
  registerFinanceCommands,
} from "./handlers/finance-commands.js";
import { registerStatisticMenu } from "./handlers/statistic-menu.js";
import {
  createDailySummaryFanout,
  createDailySummaryUserJob,
  dailySummaryScheduler,
} from "./jobs/daily-summary-job.js";
import { createAdvertiserReportService } from "./services/advertiser-report-service.js";
import { createDailySummaryService } from "./services/daily-summary-service.js";
import { createFinanceService } from "./services/finance-service.js";
import { createReportService } from "./services/report-service.js";

export interface AnalyticsModuleDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly channels: ChannelsApi;
  readonly posts: PostsApi;
  readonly tenantDirectory: Pick<
    TenantDirectory,
    "nextTenantNumber" | "getDisplayNames" | "getUserLocale" | "listTenantAdminIds"
  >;
  /** Standard post-card renderer owned by the posts module. */
  readonly renderPostCard: (
    ctx: BotContext,
    tenant: TenantContext,
    postNumber: number,
  ) => Promise<void>;
  /** Templates for the click-tracking flag and reaction summaries (Task 41). */
  readonly templates: Pick<TemplatesModule, "getReactionSummary" | "services">;
  /** MTProto view client; null in the webhook server and when keys are missing. */
  readonly views: MtprotoViews | null;
  /** All three MTProto env keys are set (the manual button is visible). */
  readonly viewsEnabled: boolean;
  readonly publicBaseUrl: string | undefined;
  readonly statsQueue: Queue;
  readonly notificationsQueue: Queue;
  readonly defaultTimezone: string;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  readonly clock?: Clock;
}

export interface AnalyticsModule {
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly MenuSection[];
  readonly menuContribution: ReturnType<typeof createAdPostMenuContribution>;
  readonly publishGates: readonly [AdDealService["publishGate"]];
  readonly contentTransformers: readonly [
    AdDealService["labelTransformer"],
    ReturnType<typeof createClickTrackingService>["clickTransformer"],
  ];
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
  readonly routes: readonly [];
  /** Schedules view checkpoints after publish; null without the MTProto client. */
  readonly publishedListener: PostPublishedListener | null;
  readonly registerRoutes: (server: FastifyInstance) => void;
  readonly services: {
    readonly adDeals: AdDealService;
    readonly advertisers: AdvertiserService;
    readonly finance: ReturnType<typeof createFinanceService>;
    readonly reports: ReturnType<typeof createReportService>;
  };
}

/** Advertising posts, deals, advertiser CRM and channel marking settings. */
export function createAnalyticsModule(deps: AnalyticsModuleDeps): AnalyticsModule {
  const logger = deps.logger.child({ module: "analytics" });
  const adDeals = createAdDealService({
    db: deps.db,
    posts: deps.posts,
    channels: deps.channels,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const advertisers = createAdvertiserService({
    db: deps.db,
    channels: deps.channels,
    posts: deps.posts,
    directory: deps.tenantDirectory,
    logger,
  });
  const finance = createFinanceService({
    db: deps.db,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    logger,
  });
  const reports = createReportService({
    db: deps.db,
    posts: deps.posts,
    channels: deps.channels,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const advertiserReports = createAdvertiserReportService({
    db: deps.db,
    posts: deps.posts,
    channels: deps.channels,
    templates: deps.templates,
    i18n: deps.i18n,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const dailySummary = createDailySummaryService({
    db: deps.db,
    channels: deps.channels,
    posts: deps.posts,
    directory: deps.tenantDirectory,
    getBotApi: deps.getBotApi,
    rateLimiter: deps.rateLimiter,
    i18n: deps.i18n,
    logger,
    defaultTimezone: deps.defaultTimezone,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const menuContribution = createAdPostMenuContribution({
    deals: adDeals,
    channels: deps.channels,
    posts: deps.posts,
    renderPostCard: deps.renderPostCard,
    viewsEnabled: deps.viewsEnabled,
  });
  const clickTracking = createClickTrackingService({
    db: deps.db,
    logger,
    publicBaseUrl: deps.publicBaseUrl,
    templates: deps.templates.services.templates,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const menuDeps = {
    deals: adDeals,
    channels: deps.channels,
    posts: deps.posts,
    renderPostCard: deps.renderPostCard,
  };
  const advertiserDeps = { advertisers, advertiserReports, i18n: deps.i18n, logger };
  const financeDeps = {
    finance,
    channels: deps.channels,
    i18n: deps.i18n,
    ...(deps.clock ? { clock: deps.clock } : {}),
  };
  const markingDeps = { channels: deps.channels, i18n: deps.i18n };

  const composer = new Composer<BotContext>();
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createAdDealConversation({
        i18n: deps.i18n,
        deals: adDeals,
        advertisers,
        logger,
      }),
      AD_DEAL_CONVERSATION,
    ),
    createConversation<BotContext, BotConversationContext>(
      createAdvertiserCreateConversation(advertiserDeps),
      ADVERTISER_CREATE_CONVERSATION,
    ),
    createConversation<BotContext, BotConversationContext>(
      createAdvertiserEditConversation(advertiserDeps),
      ADVERTISER_EDIT_CONVERSATION,
    ),
    createConversation<BotContext, BotConversationContext>(
      createLabelTemplateConversation(markingDeps),
      LABEL_TEMPLATE_CONVERSATION,
    ),
    createConversation<BotContext, BotConversationContext>(
      createFinanceEntryConversation(financeDeps),
      FINANCE_ENTRY_CONVERSATION,
    ),
  );
  registerAdPostMenu(composer, menuDeps);
  registerAdvertisersMenu(composer, advertiserDeps);
  registerMarkingSettings(composer, markingDeps);
  registerStatsMenu(composer, {
    posts: deps.posts,
    channels: deps.channels,
    statsQueue: deps.statsQueue,
    viewsEnabled: deps.viewsEnabled,
  });
  registerStatisticMenu(composer, {
    reports,
    finance,
    channels: deps.channels,
    directory: deps.tenantDirectory,
  });
  registerFinanceCommands(composer, financeDeps);

  const visible = (ctx: BotContext) => ctx.tenant !== undefined;
  const menuSections: MenuSection[] = [
    {
      id: "advertisers",
      order: 600,
      labelKey: "analytics-menu-advertisers",
      callback: "av|0|pg.0",
      visible,
    },
    {
      id: "statistic",
      order: 610,
      labelKey: "analytics-menu-statistic",
      callback: "st|0|h",
      visible,
    },
  ];

  const clock = deps.clock;
  const jobs: JobRegistration[] = [
    createDailySummaryFanout({
      db: deps.db,
      notificationsQueue: deps.notificationsQueue,
      logger,
      defaultTimezone: deps.defaultTimezone,
      ...(clock ? { clock } : {}),
    }),
    createDailySummaryUserJob({
      sendForSubscription: (subscriptionId) => dailySummary.sendForSubscription(subscriptionId),
    }),
    createMemberSnapshotsFanout({
      channels: deps.channels,
      statsQueue: deps.statsQueue,
      logger,
      ...(clock ? { clock } : {}),
    }),
    createMemberSnapshotJob({
      db: deps.db,
      channels: deps.channels,
      getBotApi: deps.getBotApi,
      rateLimiter: deps.rateLimiter,
      logger,
      ...(clock ? { clock } : {}),
    }),
    createPostStatsJob({
      db: deps.db,
      posts: deps.posts,
      channels: deps.channels,
      templates: deps.templates,
      views: deps.views,
      logger,
      ...(clock ? { clock } : {}),
    }),
  ];
  const publishedListener = deps.views
    ? createPostPublishedStatsListener({
        logger,
        statsQueue: deps.statsQueue,
        ...(clock ? { clock } : {}),
      })
    : null;

  logger.debug("analytics module ready");
  return {
    composer,
    menuSections,
    menuContribution,
    publishGates: [adDeals.publishGate],
    contentTransformers: [adDeals.labelTransformer, clickTracking.clickTransformer],
    jobs,
    schedulers: [memberSnapshotsScheduler(), dailySummaryScheduler(deps.defaultTimezone)],
    routes: [],
    publishedListener,
    registerRoutes: (server) =>
      registerClickRedirectRoute(server, { clicks: clickTracking, logger }),
    services: { adDeals, advertisers, finance, reports },
  };
}
