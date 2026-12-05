import { Composer } from "grammy";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { AppConfig } from "../../infrastructure/config/index.js";
import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type {
  BotRateLimiter,
  JobRegistration,
  QueueName,
  SchedulerRegistration,
} from "../../infrastructure/queue/index.js";
import type {
  BotContext,
  BotRegistry,
  BotRuntimeControl,
  MenuSection,
} from "../../infrastructure/telegram/index.js";
import { systemClock, type Clock } from "../../shared/index.js";
import type { ChannelsModule } from "../channels/index.js";
import type { PostsModule } from "../posts/index.js";
import type { TenantsModule } from "../tenants/index.js";
import { announcementAwaitKey, createAnnouncementComposer } from "./handlers/announcement.js";
import { createAdminMenuComposer } from "./handlers/admin-menu.js";
import { createAnnouncementJob } from "./jobs/announcement-job.js";
import { createMonitoringJobs } from "./jobs/monitoring-jobs.js";
import { createAnnouncementRepository } from "./repositories/announcement-repository.js";
import { createAdminBotsService } from "./services/admin-bots-service.js";
import { createAdminStatsService } from "./services/admin-stats-service.js";
import { createAlertService } from "./services/alert-service.js";
import { createAnnouncementService } from "./services/announcement-service.js";
import { createFailureAggregator } from "./services/failure-aggregator.js";
import { createHeartbeatWatcher } from "./services/heartbeat-watcher.js";

export type { AdminBotRow } from "../tenants/index.js";
export type { InstanceStats } from "./services/admin-stats-service.js";
export type { AnnouncementJobData } from "./services/announcement-service.js";
export { ANNOUNCEMENT_SEND_JOB } from "./jobs/announcement-job.js";
export {
  classifyFailure,
  evaluateBacklog,
  evaluateHeartbeat,
  type BacklogState,
  type HeartbeatState,
} from "./models/alert-rules.js";
export type { AlertInput, AlertKind, AlertService } from "./services/alert-service.js";
export { createAlertService } from "./services/alert-service.js";
export {
  createFailureAggregator,
  type FailureAggregate,
  type FailureAggregator,
} from "./services/failure-aggregator.js";
export { createHeartbeatWatcher, type HeartbeatWatcher } from "./services/heartbeat-watcher.js";
export { createWebhookHealthAlertHandler } from "./services/webhook-health-alerts.js";
export { ALERT_DIGEST_JOB, ALERT_FLUSH_JOB, QUEUE_WATCH_JOB } from "./jobs/monitoring-jobs.js";

export interface AdminModuleDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly logger: Logger;
  readonly config: AppConfig;
  readonly i18n: I18n;
  readonly queues: Readonly<Record<QueueName, Queue>>;
  readonly tenants: TenantsModule;
  readonly channels: ChannelsModule;
  readonly posts: PostsModule;
  readonly registry: BotRegistry;
  readonly rateLimiter: BotRateLimiter;
  readonly runtime?: BotRuntimeControl;
  readonly clock?: Clock;
}

export interface AdminModule {
  /** Clears the one-message announcement input wait; true when it was active. */
  clearAnnouncementWait(botId: string, userId: number): Promise<boolean>;
  readonly services: {
    readonly stats: ReturnType<typeof createAdminStatsService>;
    readonly bots: ReturnType<typeof createAdminBotsService>;
    readonly announcements: ReturnType<typeof createAnnouncementService>;
    readonly alerts: ReturnType<typeof createAlertService>;
    readonly failures: ReturnType<typeof createFailureAggregator>;
    readonly heartbeatWatcher: ReturnType<typeof createHeartbeatWatcher>;
  };
  readonly composer: Composer<BotContext>;
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
  readonly menuSections: readonly MenuSection[];
}

/** Instance administration inside the primary bot: stats, kill switches and announcements. */
export function createAdminModule(deps: AdminModuleDeps): AdminModule {
  const logger = deps.logger.child({ module: "admin" });
  const clock = deps.clock ?? systemClock;
  const repo = createAnnouncementRepository(deps.db);
  const stats = createAdminStatsService({
    tenants: deps.tenants,
    channels: deps.channels,
    posts: deps.posts,
    queues: deps.queues,
    config: deps.config,
  });
  const supportUrl = (deps.config as AppConfig & { supportUrl?: string }).supportUrl;
  const bots = createAdminBotsService({
    tenants: deps.tenants,
    registry: deps.registry,
    i18n: deps.i18n,
    logger,
    ...(supportUrl ? { supportUrl } : {}),
  });
  const announcements = createAnnouncementService({
    repo,
    tenants: deps.tenants,
    notificationsQueue: deps.queues.notifications,
    logger,
  });
  const alerts = createAlertService({
    redis: deps.redis,
    logger,
    config: deps.config,
    i18n: deps.i18n,
    tenants: deps.tenants,
    registry: deps.registry,
    rateLimiter: deps.rateLimiter,
    clock,
  });
  const failures = createFailureAggregator({ redis: deps.redis, logger });
  const heartbeatWatcher = createHeartbeatWatcher({
    redis: deps.redis,
    alerts,
    logger,
    clock,
  });
  const monitoring = createMonitoringJobs({
    alerts,
    failures,
    stats,
    posts: deps.posts,
    queues: deps.queues,
    redis: deps.redis,
    config: deps.config,
    i18n: deps.i18n,
    logger,
    clock,
  });
  const job = createAnnouncementJob({
    repo,
    tenants: deps.tenants,
    registry: deps.registry,
    rateLimiter: deps.rateLimiter,
    i18n: deps.i18n,
    logger,
    clock,
  });

  const composer = new Composer<BotContext>();
  composer.use(
    createAnnouncementComposer({
      tenants: deps.tenants,
      announcements,
      redis: deps.redis,
      logger,
    }),
  );
  composer.use(
    createAdminMenuComposer({
      tenants: deps.tenants,
      stats,
      bots,
      logger,
      clock,
    }),
  );

  return {
    async clearAnnouncementWait(botId, userId) {
      return (await deps.redis.del(announcementAwaitKey(botId, userId))) > 0;
    },
    services: { stats, bots, announcements, alerts, failures, heartbeatWatcher },
    composer,
    jobs: [job, ...monitoring.jobs],
    schedulers: monitoring.schedulers,
    menuSections: [
      {
        id: "admin",
        order: 960,
        labelKey: "admin-menu-button",
        callback: "adm|home|0",
        visible: async (ctx) =>
          ctx.botRecord.kind === "primary" &&
          ctx.from !== undefined &&
          deps.tenants.instance.isInstanceAdmin(ctx.from.id),
      },
    ],
  };
}
