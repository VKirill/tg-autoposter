import { Composer, type MiddlewareFn } from "grammy";

import type { SecretBox } from "../../infrastructure/crypto/index.js";
import type { Database, DbOrTx } from "../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type {
  ApiFactory,
  BotContext,
  BotRegistry,
  BotRuntimeControl,
  MenuRegistry,
  MenuSection,
  PendingInputStore,
} from "../../infrastructure/telegram/index.js";
import type { JobRegistration, SchedulerRegistration } from "../../infrastructure/queue/index.js";
import type { Clock } from "../../shared/index.js";
import { createAccessMiddleware, createUserMiddleware } from "./handlers/access.js";
import { createBotSettingsComposer } from "./handlers/bot-settings.js";
import { createHelpComposer } from "./handlers/help.js";
import { createPreAccessComposer } from "./handlers/language.js";
import { TENANTS_MENU_SECTIONS, createMainMenuComposer } from "./handlers/main-menu.js";
import { createOnboardingComposer } from "./handlers/onboarding.js";
import {
  createAccessService,
  type AccessService,
  type MemberResolver,
} from "./services/access-service.js";
import type { UpdatesTarget } from "./services/bot-registration.js";
import {
  createBotService,
  type BotLifecycleHooks,
  type BotService,
} from "./services/bot-service.js";
import { createInstanceService, type InstanceService } from "./services/instance-service.js";
import {
  createTenantInstanceQueries,
  type TenantInstanceQueries,
} from "./services/instance-queries.js";
import { createOnboardingService } from "./services/onboarding-service.js";
import { createOwnerNotifier, type OwnerNotifier } from "./services/owner-notifier.js";
import {
  createWebhookHealthJob,
  webhookHealthScheduler,
  type WebhookHealthSummary,
} from "./jobs/webhook-health-job.js";
import { telegramUserRepository } from "./repositories/telegram-user-repository.js";
import { tenantCounterRepository } from "./repositories/tenant-counter-repository.js";
import { tenantRepository } from "./repositories/tenant-repository.js";
import {
  createTelegramUserService,
  type TelegramUserService,
} from "./services/telegram-user-service.js";

export { ADMIN_COMMANDS, BOT_COMMANDS, type BotCommandSpec } from "./models/bot-commands.js";
export { BOT_STATUSES, type BotStatus } from "./models/bot.js";
export { decidePrimaryAccess, type PrimaryAccessDecision } from "./models/primary-access.js";
export { renderMainMenu } from "./handlers/main-menu.js";
export type { AccessService, MemberResolver } from "./services/access-service.js";
export {
  applyBotCommands,
  webhookUrlFor,
  type UpdatesTarget,
} from "./services/bot-registration.js";
export {
  createBotCredentialsProvider,
  createWebhookSecretVerifier,
} from "./services/bot-credentials.js";
export type { BotLifecycleHooks, BotService, BotTarget, BotView } from "./services/bot-service.js";
export type { InstanceService, PrimaryAccess } from "./services/instance-service.js";
export type { AdminBotRow, TenantInstanceQueries } from "./services/instance-queries.js";
export type { TelegramUserService } from "./services/telegram-user-service.js";
export type { OwnerNotifier } from "./services/owner-notifier.js";
export { WEBHOOK_HEALTH_JOB, type WebhookHealthSummary } from "./jobs/webhook-health-job.js";

export interface TenantsConfig {
  /** True on the owner's hosted instance; false for a self-hosted copy. */
  readonly hostedMode: boolean;
  readonly updates: UpdatesTarget;
  readonly botToken: string | undefined;
  readonly adminTelegramIds: readonly number[];
  readonly sourceCodeUrl: string;
  readonly supportUrl?: string | undefined;
  readonly updatesChannelUrl?: string | undefined;
  readonly defaultLocale: Locale;
  readonly defaultTimezone: string;
}

export interface TenantsModuleDeps {
  readonly db: Database;
  readonly config: TenantsConfig;
  readonly secretBox: SecretBox;
  readonly apiFactory: ApiFactory;
  readonly registry: BotRegistry;
  readonly i18n: I18n;
  readonly pendingInput: PendingInputStore;
  readonly menuRegistry: MenuRegistry;
  readonly hooks?: BotLifecycleHooks;
  /** Lazy runtime control used by instance-admin disable/enable actions. */
  readonly runtime?: () => BotRuntimeControl | undefined;
  readonly onWebhookHealthSummary?: (summary: WebhookHealthSummary) => Promise<void>;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export interface TenantsModule {
  readonly bots: BotService;
  readonly instance: InstanceService;
  readonly users: TelegramUserService;
  readonly access: AccessService;
  /** First: records the sender and applies the stored language. */
  readonly userMiddleware: MiddlewareFn<BotContext>;
  /** Before the access check on every bot: `/lang`, `/help` and the pasted-token guard. */
  readonly preAccessComposer: Composer<BotContext>;
  /** Installed on the primary bot only (`record.kind === "primary"`). */
  readonly onboardingComposer: Composer<BotContext>;
  /** Stops strangers in private chats; sets `ctx.tenant`. */
  readonly accessMiddleware: MiddlewareFn<BotContext>;
  /** Main menu, `/bot` and `/updatebot`, after the access check. */
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly MenuSection[];
  readonly notifier: OwnerNotifier;
  /** Instance-wide reads for the admin module; no tenant scoping. */
  readonly instanceQueries: TenantInstanceQueries;
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
  registerMemberResolver(resolver: MemberResolver): void;
  /** Owner and admins of the tenant (Telegram user ids). */
  listTenantAdminIds(tenantId: string): Promise<readonly number[]>;
  /** Name fields of a known Telegram user; `null` if never seen. */
  describeUser(
    telegramUserId: number,
  ): Promise<{ firstName: string | null; username: string | null } | null>;
  /** Display names for reports: `@username`, else first name, else `id<telegramUserId>`. */
  getDisplayNames(telegramUserIds: readonly number[]): Promise<Map<number, string>>;
  /** Chosen language, else Telegram language, else the default locale. */
  getUserLocale(telegramUserId: number): Promise<Locale>;
  /** Next per-tenant human number for `kind` (`channel`, `post`, ...); runs inside `db` (may be a transaction). */
  nextTenantNumber(db: DbOrTx, tenantId: string, kind: string): Promise<number>;
}

/** Tenants, their users and bots, onboarding, access and the main menu. */
export function createTenantsModule(deps: TenantsModuleDeps): TenantsModule {
  const logger = deps.logger.child({ module: "tenants" });
  const { config, db, i18n, pendingInput, registry } = deps;
  const access = createAccessService({ db, logger });
  const bots = createBotService({
    db,
    updates: config.updates,
    secretBox: deps.secretBox,
    apiFactory: deps.apiFactory,
    registry,
    i18n,
    invalidateAccess: (tenantId) => access.invalidateTenant(tenantId),
    ...(deps.hooks ? { hooks: deps.hooks } : {}),
    ...(deps.runtime ? { runtime: deps.runtime } : {}),
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const instance = createInstanceService({
    db,
    config,
    secretBox: deps.secretBox,
    apiFactory: deps.apiFactory,
    registry,
    i18n,
    invalidateAccess: (tenantId) => access.invalidateTenant(tenantId),
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const users = createTelegramUserService({ db, i18n });
  const onboarding = createOnboardingService({
    db,
    hostedMode: config.hostedMode,
    bots,
    i18n,
    logger,
  });

  const notifier = createOwnerNotifier({
    db,
    i18n,
    registry,
    instance,
    defaultLocale: config.defaultLocale,
    logger,
  });
  const webhookHealth = createWebhookHealthJob({
    bots,
    notifier,
    registry,
    updates: config.updates,
    logger,
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.onWebhookHealthSummary ? { onWebhookHealthSummary: deps.onWebhookHealthSummary } : {}),
  });

  deps.menuRegistry.add(TENANTS_MENU_SECTIONS);
  const composer = new Composer<BotContext>();
  composer.use(createMainMenuComposer(deps.menuRegistry));
  composer.use(
    createBotSettingsComposer({
      bots,
      registry,
      pendingInput,
      config: { defaultTimezone: config.defaultTimezone, updatesMode: config.updates.mode },
    }),
  );

  const preAccessComposer = new Composer<BotContext>();
  preAccessComposer.use(
    createPreAccessComposer({ users, access, pendingInput, menuRegistry: deps.menuRegistry }),
  );
  preAccessComposer.use(
    createHelpComposer({
      instance,
      access,
      config: {
        supportUrl: config.supportUrl,
        updatesChannelUrl: config.updatesChannelUrl,
        sourceCodeUrl: config.sourceCodeUrl,
      },
    }),
  );

  logger.debug(
    { hostedMode: config.hostedMode, updates: config.updates.mode },
    "tenants module ready",
  );
  return {
    bots,
    instance,
    users,
    access,
    userMiddleware: createUserMiddleware(users),
    preAccessComposer,
    onboardingComposer: createOnboardingComposer({
      config,
      instance,
      access,
      onboarding,
      pendingInput,
    }),
    accessMiddleware: createAccessMiddleware({ access, instance, config }),
    composer,
    menuSections: TENANTS_MENU_SECTIONS,
    notifier,
    instanceQueries: createTenantInstanceQueries(db),
    jobs: [webhookHealth.registration],
    schedulers: [webhookHealthScheduler],
    registerMemberResolver: (resolver) => access.registerMemberResolver(resolver),
    listTenantAdminIds: (tenantId) => tenantRepository.listAdminIds(db, tenantId),
    async describeUser(telegramUserId) {
      const row = await telegramUserRepository.findById(db, telegramUserId);
      return row ? { firstName: row.firstName, username: row.username } : null;
    },
    async getDisplayNames(telegramUserIds) {
      const names = new Map<number, string>();
      await Promise.all(
        [...new Set(telegramUserIds)].map(async (telegramUserId) => {
          const row = await telegramUserRepository.findById(db, telegramUserId);
          names.set(
            telegramUserId,
            row?.username ? `@${row.username}` : row?.firstName || `id${telegramUserId}`,
          );
        }),
      );
      return names;
    },
    getUserLocale: (telegramUserId) => users.getLocale(telegramUserId, undefined),
    nextTenantNumber: (tx, tenantId, kind) =>
      tenantCounterRepository.nextNumber(tx, tenantId, kind),
  };
}
