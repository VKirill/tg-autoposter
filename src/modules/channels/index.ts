import { count, eq } from "drizzle-orm";
import type { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { JobRegistration, SchedulerRegistration } from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  MenuSection,
  PendingInputStore,
} from "../../infrastructure/telegram/index.js";
import type { Clock } from "../../shared/index.js";
import { createChannelsComposer, isTenantAdmin } from "./handlers/composer.js";
import { createRightsCheckJob, rightsCheckScheduler } from "./jobs/rights-check-job.js";
import { createChannelNotifier, type ChannelNotifier } from "./services/channel-notifier.js";
import { createChannelService, type ChannelService } from "./services/channel-service.js";
import {
  createChannelSettingsService,
  type ChannelSettingsService,
} from "./services/channel-settings-service.js";
import { createTopicService, type TopicService } from "./services/topic-service.js";
import { createTeamService, type TeamService } from "./services/team-service.js";
import type { BotApiProvider, TenantDirectory } from "./types.js";

import { createChannelCardSections, type ChannelCardSection } from "./handlers/card-sections.js";
import { channelRepository } from "./repositories/channel-repository.js";
import { channels } from "./schema.js";
export {
  CHANNEL_KINDS,
  DEACTIVATION_REASONS,
  MEMBER_ROLES,
  type ChannelKind,
  type DeactivationReason,
  type MemberRole,
} from "./models/channel-kind.js";
export {
  CHANNEL_ACTIONS,
  missingActions,
  type BotRightsSnapshot,
  type ChannelAction,
} from "./models/channel-rights.js";
export type { NotifyButton, NotifyExtra } from "./services/channel-notifier.js";
export { RIGHTS_CHECK_JOB, type RightsCheckSummary } from "./jobs/rights-check-job.js";
export {
  RIGHTS_CACHE_TTL_MS,
  type ConnectChatResult,
  type RequireRightsOptions,
} from "./services/channel-service.js";
export { PERMISSIONS, type EffectiveRole, type Permission } from "./models/permissions.js";
export { normalizeChannelSettings, type ChannelSettings } from "./models/channel-settings.js";
export type {
  ChannelSettingsPatch,
  ChannelSettingsService,
} from "./services/channel-settings-service.js";
export type { ChannelMemberResolver, EffectiveAccess } from "./services/team-service.js";
export type { BotApiProvider, BotHandle, ChannelView, TenantDirectory } from "./types.js";
export type { TopicView } from "./services/topic-service.js";

/** Public channels API used by later modules (posts, media, audience, analytics). */
export type { ChannelCardSection } from "./handlers/card-sections.js";

export interface ChannelsApi {
  readonly requireRights: ChannelService["requireRights"];
  readonly refreshRights: ChannelService["refreshRights"];
  readonly getChannel: ChannelService["getChannel"];
  readonly getChannelByNumber: ChannelService["getChannelByNumber"];
  readonly getChannelByChat: ChannelService["getChannelByChat"];
  readonly listChannels: ChannelService["listChannels"];
  /**
   * Cross-tenant keyset paging over active channels for maintenance fan-out jobs.
   * Rows carry only what the fan-out needs; consumers load details per tenant.
   */
  readonly listActiveChannelsPage: (
    afterId: string | null,
    limit: number,
  ) => Promise<readonly { readonly id: string; readonly tenantId: string }[]>;
  readonly notifyUsers: ChannelNotifier["notifyUsers"];
  readonly notifyTenantAdmins: ChannelNotifier["notifyTenantAdmins"];
  readonly requirePermission: TeamService["requirePermission"];
  readonly listChannelsWithPermission: TeamService["listChannelsWithPermission"];
  readonly hasAnyPermission: TeamService["hasAnyPermission"];
  readonly getEffectiveRole: TeamService["getEffectiveRole"];
  readonly memberResolver: TeamService["memberResolver"];
  readonly listTopics: TopicService["listTopics"];
  readonly removeTopic: TopicService["removeTopic"];
  readonly getChannelSettings: ChannelSettingsService["getChannelSettings"];
  readonly updateChannelSettings: ChannelSettingsService["updateChannelSettings"];
}

export interface ChannelsModuleDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly pendingInput: PendingInputStore;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly config: { readonly defaultTimezone: string };
  readonly getBotApi: BotApiProvider;
  readonly tenantDirectory: TenantDirectory;
  /** Renders the tenants main menu after a team invite is accepted. */
  readonly openMainMenu: (ctx: BotContext) => Promise<void>;
  readonly clock?: Clock;
}

export interface ChannelsInstanceQueries {
  countActiveChannels(): Promise<number>;
}

export interface ChannelsModule {
  readonly api: ChannelsApi;
  /** Instance-wide reads for the admin module. */
  readonly instanceQueries: ChannelsInstanceQueries;
  /** Adds a button to the channel card (templates, audience, integrations). */
  registerChannelCardSection(section: ChannelCardSection): void;
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly MenuSection[];
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
}

/** Channels, groups and forums of tenant bots: connection, rights, team. */
export function createChannelsModule(deps: ChannelsModuleDeps): ChannelsModule {
  const logger = deps.logger.child({ module: "channels" });
  const team = createTeamService({
    db: deps.db,
    getBotApi: deps.getBotApi,
    directory: deps.tenantDirectory,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const service = createChannelService({
    db: deps.db,
    getBotApi: deps.getBotApi,
    directory: deps.tenantDirectory,
    config: deps.config,
    requirePermission: team.requirePermission,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const settings = createChannelSettingsService({
    db: deps.db,
    logger,
    requirePermission: team.requirePermission,
  });
  const notifier = createChannelNotifier({
    i18n: deps.i18n,
    directory: deps.tenantDirectory,
    getBotApi: deps.getBotApi,
    logger,
  });
  service.registerAdderCheck(team.adderCheck);
  const topics = createTopicService({ db: deps.db, logger });
  const cardSections = createChannelCardSections();
  const composer = createChannelsComposer({
    cardSections,
    service,
    team,
    topics,
    notifier,
    directory: deps.tenantDirectory,
    redis: deps.redis,
    pendingInput: deps.pendingInput,
    i18n: deps.i18n,
    defaultTimezone: deps.config.defaultTimezone,
    openMainMenu: deps.openMainMenu,
    async canManageChannels(ctx) {
      if (isTenantAdmin(ctx)) return true;
      return ctx.tenant ? team.hasAnyPermission(ctx.tenant, "manage_channel") : false;
    },
  });

  const rightsCheck = createRightsCheckJob({
    db: deps.db,
    getBotApi: deps.getBotApi,
    notifier,
    directory: deps.tenantDirectory,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const visibleToChannels = (ctx: BotContext) => ctx.tenant !== undefined;
  const visibleToTeam = async (ctx: BotContext) => {
    const tenant = ctx.tenant;
    if (!tenant) return false;
    if (isTenantAdmin(ctx)) return true;
    return (await team.listChannelsWithPermission(tenant, "manage_team")).length > 0;
  };
  const menuSections: MenuSection[] = [
    {
      id: "channels",
      order: 20,
      labelKey: "channels-menu-label",
      callback: "ch|0|list.0",
      visible: visibleToChannels,
    },
    {
      id: "team",
      order: 30,
      labelKey: "team-menu-label",
      callback: "tm|0|list",
      visible: visibleToTeam,
    },
  ];

  logger.debug("channels module ready");
  return {
    api: {
      requireRights: service.requireRights,
      refreshRights: service.refreshRights,
      getChannel: service.getChannel,
      getChannelByNumber: service.getChannelByNumber,
      getChannelByChat: service.getChannelByChat,
      listChannels: service.listChannels,
      async listActiveChannelsPage(afterId, limit) {
        const rows = await channelRepository.listActivePage(deps.db, afterId, limit);
        return rows.map((row) => ({ id: row.id, tenantId: row.tenantId }));
      },
      notifyUsers: notifier.notifyUsers,
      notifyTenantAdmins: notifier.notifyTenantAdmins,
      requirePermission: team.requirePermission,
      listChannelsWithPermission: team.listChannelsWithPermission,
      hasAnyPermission: team.hasAnyPermission,
      getEffectiveRole: team.getEffectiveRole,
      memberResolver: team.memberResolver,
      listTopics: topics.listTopics,
      removeTopic: topics.removeTopic,
      getChannelSettings: settings.getChannelSettings,
      updateChannelSettings: settings.updateChannelSettings,
    },
    instanceQueries: {
      async countActiveChannels() {
        const [row] = await deps.db
          .select({ count: count() })
          .from(channels)
          .where(eq(channels.isActive, true));
        return row?.count ?? 0;
      },
    },
    registerChannelCardSection: (section) => cardSections.register(section),
    composer,
    menuSections,
    jobs: [rightsCheck.registration],
    schedulers: [rightsCheckScheduler(deps.config.defaultTimezone)],
  };
}
