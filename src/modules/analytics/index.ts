import { createConversation } from "@grammyjs/conversations";
import { Composer } from "grammy";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { JobRegistration } from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  BotConversationContext,
  MenuSection,
} from "../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../shared/index.js";
import type { ChannelsApi, TenantDirectory } from "../channels/index.js";
import type { PostsApi } from "../posts/index.js";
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

export interface AnalyticsModuleDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly channels: ChannelsApi;
  readonly posts: PostsApi;
  readonly tenantDirectory: Pick<TenantDirectory, "nextTenantNumber">;
  /** Standard post-card renderer owned by the posts module. */
  readonly renderPostCard: (
    ctx: BotContext,
    tenant: TenantContext,
    postNumber: number,
  ) => Promise<void>;
}

export interface AnalyticsModule {
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly MenuSection[];
  readonly menuContribution: ReturnType<typeof createAdPostMenuContribution>;
  readonly publishGates: readonly [AdDealService["publishGate"]];
  readonly contentTransformers: readonly [AdDealService["labelTransformer"]];
  readonly jobs: readonly JobRegistration[];
  readonly routes: readonly [];
  readonly services: {
    readonly adDeals: AdDealService;
    readonly advertisers: AdvertiserService;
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
  });
  const advertisers = createAdvertiserService({
    db: deps.db,
    channels: deps.channels,
    posts: deps.posts,
    directory: deps.tenantDirectory,
    logger,
  });
  const menuContribution = createAdPostMenuContribution({
    deals: adDeals,
    channels: deps.channels,
    posts: deps.posts,
    renderPostCard: deps.renderPostCard,
  });
  const menuDeps = {
    deals: adDeals,
    channels: deps.channels,
    posts: deps.posts,
    renderPostCard: deps.renderPostCard,
  };
  const advertiserDeps = { advertisers, i18n: deps.i18n, logger };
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
  );
  registerAdPostMenu(composer, menuDeps);
  registerAdvertisersMenu(composer, advertiserDeps);
  registerMarkingSettings(composer, markingDeps);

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

  logger.debug("analytics module ready");
  return {
    composer,
    menuSections,
    menuContribution,
    publishGates: [adDeals.publishGate],
    contentTransformers: [adDeals.labelTransformer],
    jobs: [],
    routes: [],
    services: { adDeals, advertisers },
  };
}
