import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import { DomainError, err, ok, type Result, type TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, ChannelView, ChannelsApi } from "../../channels/index.js";
import type { PostContentJson, PostsApi } from "../../posts/index.js";
import {
  APPROVE_DELAY_PRESETS,
  MAX_WELCOME_MESSAGES,
  WELCOME_DELAY_PRESETS,
} from "../models/join-flow.js";
import { joinSettingsRepository } from "../repositories/join-settings-repository.js";
import type { SubscriberStatusCounts } from "../repositories/subscriber-repository.js";
import { subscriberRepository } from "../repositories/subscriber-repository.js";
import { welcomeMessageRepository } from "../repositories/welcome-message-repository.js";
import type { JoinSettingsRow, WelcomeMessageRow } from "../schema.js";
import { sendWelcomeMessage } from "./join-request-service.js";

export interface JoinSettingsScreen {
  readonly channel: ChannelView;
  readonly settings: JoinSettingsRow;
  readonly welcomes: readonly WelcomeMessageRow[];
  readonly stats: SubscriberStatusCounts;
}

export interface JoinSettingsService {
  getScreen(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<JoinSettingsScreen, DomainError>>;
  toggleAutoApprove(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<JoinSettingsScreen, DomainError>>;
  setApproveDelay(
    tenant: TenantContext,
    channelId: string,
    seconds: number,
  ): Promise<Result<JoinSettingsScreen, DomainError>>;
  toggleWelcome(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<JoinSettingsScreen, DomainError>>;
  toggleStartButton(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<JoinSettingsScreen, DomainError>>;
  addWelcome(
    tenant: TenantContext,
    channelId: string,
    content: PostContentJson,
    delaySeconds: number,
  ): Promise<Result<WelcomeMessageRow, DomainError>>;
  setWelcomeDelay(
    tenant: TenantContext,
    channelId: string,
    position: number,
    delaySeconds: number,
  ): Promise<Result<void, DomainError>>;
  removeWelcome(
    tenant: TenantContext,
    channelId: string,
    position: number,
  ): Promise<Result<void, DomainError>>;
  previewWelcome(
    tenant: TenantContext,
    channelId: string,
    position: number,
  ): Promise<Result<void, DomainError>>;
}

export interface JoinSettingsServiceDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "getChannel" | "requirePermission" | "requireRights">;
  readonly posts: Pick<PostsApi, "validateContent" | "contentToSendPlan" | "executeSendPlan">;
  readonly botApi: BotApiProvider;
  readonly i18n: I18n;
  readonly logger: Logger;
}

function defaultSettings(tenantId: string, channelId: string): JoinSettingsRow {
  return {
    channelId,
    tenantId,
    autoApprove: false,
    approveDelaySeconds: 0,
    welcomeEnabled: false,
    startButtonEnabled: true,
    updatedAt: new Date(0),
  };
}

function notFound(): DomainError {
  return new DomainError("channel_not_found", "channels-error-not-found");
}

function badDelay(): DomainError {
  return new DomainError("audience_bad_delay", "common-error-expired");
}

function missingRightsError(missing: readonly string[]): DomainError {
  return new DomainError("audience_rights_missing", "audience-rights-missing", {
    rights: missing.join(", "),
  });
}

function missingFromRightsError(
  error: DomainError,
  fallback: readonly string[],
): readonly string[] {
  const raw = error.params.missing;
  if (typeof raw !== "string" || raw === "") return fallback;
  return raw.split(",").map((right) => right.trim());
}

function isApproveDelay(seconds: number): boolean {
  return (APPROVE_DELAY_PRESETS as readonly number[]).includes(seconds);
}

function isWelcomeDelay(seconds: number): boolean {
  return (WELCOME_DELAY_PRESETS as readonly number[]).includes(seconds);
}

export function createJoinSettingsService(deps: JoinSettingsServiceDeps): JoinSettingsService {
  const log = deps.logger.child({ component: "join-settings-service" });

  async function loadScreen(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<JoinSettingsScreen, DomainError>> {
    const permission = await deps.channels.requirePermission(tenant, channelId, "manage_channel");
    if (!permission.ok) return err(permission.error);
    const channel = await deps.channels.getChannel(tenant, channelId);
    if (!channel) return err(notFound());
    const [settingsRow, welcomes, stats] = await Promise.all([
      joinSettingsRepository.get(deps.db, tenant.tenantId, channelId),
      welcomeMessageRepository.list(deps.db, tenant.tenantId, channelId),
      subscriberRepository.countByStatus(deps.db, tenant.tenantId, channelId),
    ]);
    return ok({
      channel,
      settings: settingsRow ?? defaultSettings(tenant.tenantId, channelId),
      welcomes,
      stats,
    });
  }

  function changed(
    tenant: TenantContext,
    channelId: string,
    field: string,
    value: boolean | number,
  ): void {
    childLogger(log, {
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      channelId,
    }).info({ field, value }, "join settings changed");
  }

  async function requireRights(
    tenant: TenantContext,
    channelId: string,
    actions: readonly ("invite" | "welcome")[],
  ): Promise<Result<true, DomainError>> {
    const rights = await deps.channels.requireRights(tenant, channelId, actions, { live: true });
    if (rights.ok) return ok(true);
    if (rights.error.code === "channel_rights_missing") {
      return err(missingRightsError(missingFromRightsError(rights.error, actions)));
    }
    return err(rights.error);
  }

  return {
    getScreen: loadScreen,

    async toggleAutoApprove(tenant, channelId) {
      const screen = await loadScreen(tenant, channelId);
      if (!screen.ok) return screen;
      const rights = await requireRights(tenant, channelId, ["invite"]);
      if (!rights.ok) return err(rights.error);
      const value = !screen.value.settings.autoApprove;
      await joinSettingsRepository.upsert(deps.db, tenant.tenantId, channelId, {
        autoApprove: value,
      });
      changed(tenant, channelId, "autoApprove", value);
      return loadScreen(tenant, channelId);
    },

    async setApproveDelay(tenant, channelId, seconds) {
      if (!isApproveDelay(seconds)) return err(badDelay());
      const screen = await loadScreen(tenant, channelId);
      if (!screen.ok) return screen;
      await joinSettingsRepository.upsert(deps.db, tenant.tenantId, channelId, {
        approveDelaySeconds: seconds,
      });
      changed(tenant, channelId, "approveDelaySeconds", seconds);
      return loadScreen(tenant, channelId);
    },

    async toggleWelcome(tenant, channelId) {
      const screen = await loadScreen(tenant, channelId);
      if (!screen.ok) return screen;
      const rights = await requireRights(tenant, channelId, ["invite", "welcome"]);
      if (!rights.ok) return err(rights.error);
      const value = !screen.value.settings.welcomeEnabled;
      if (value && screen.value.welcomes.length === 0) {
        return err(new DomainError("audience_welcome_empty", "audience-welcome-empty"));
      }
      await joinSettingsRepository.upsert(deps.db, tenant.tenantId, channelId, {
        welcomeEnabled: value,
      });
      changed(tenant, channelId, "welcomeEnabled", value);
      return loadScreen(tenant, channelId);
    },

    async toggleStartButton(tenant, channelId) {
      const screen = await loadScreen(tenant, channelId);
      if (!screen.ok) return screen;
      const value = !screen.value.settings.startButtonEnabled;
      await joinSettingsRepository.upsert(deps.db, tenant.tenantId, channelId, {
        startButtonEnabled: value,
      });
      changed(tenant, channelId, "startButtonEnabled", value);
      return loadScreen(tenant, channelId);
    },

    async addWelcome(tenant, channelId, content, delaySeconds) {
      if (!isWelcomeDelay(delaySeconds)) return err(badDelay());
      const permission = await deps.channels.requirePermission(tenant, channelId, "manage_channel");
      if (!permission.ok) return err(permission.error);
      if (content.media.length >= 2) {
        return err(new DomainError("audience_welcome_album", "audience-welcome-album-unsupported"));
      }
      const issue = deps.posts
        .validateContent(content)
        .find((candidate) => candidate.severity === "error");
      if (issue) {
        return err(
          new DomainError("audience_welcome_invalid", `posts-issue-${issue.code}`, {
            ...issue.params,
          }),
        );
      }
      try {
        await joinSettingsRepository.upsert(deps.db, tenant.tenantId, channelId, {});
        const row = await welcomeMessageRepository.insertAtEnd(
          deps.db,
          tenant.tenantId,
          channelId,
          content,
          delaySeconds,
        );
        changed(tenant, channelId, "welcomeAdded", row.position);
        return ok(row);
      } catch (error) {
        if (error instanceof DomainError && error.code === "audience_welcome_limit") {
          return err(
            new DomainError("audience_welcome_limit", "audience-welcome-limit", {
              max: MAX_WELCOME_MESSAGES,
            }),
          );
        }
        throw error;
      }
    },

    async setWelcomeDelay(tenant, channelId, position, delaySeconds) {
      if (!isWelcomeDelay(delaySeconds)) return err(badDelay());
      const permission = await deps.channels.requirePermission(tenant, channelId, "manage_channel");
      if (!permission.ok) return err(permission.error);
      const row = await welcomeMessageRepository.updateDelay(
        deps.db,
        tenant.tenantId,
        channelId,
        position,
        delaySeconds,
      );
      if (!row) return err(new DomainError("audience_welcome_not_found", "common-error-not-found"));
      changed(tenant, channelId, "welcomeDelaySeconds", delaySeconds);
      return ok(undefined);
    },

    async removeWelcome(tenant, channelId, position) {
      const permission = await deps.channels.requirePermission(tenant, channelId, "manage_channel");
      if (!permission.ok) return err(permission.error);
      const removed = await welcomeMessageRepository.remove(
        deps.db,
        tenant.tenantId,
        channelId,
        position,
      );
      if (!removed) {
        return err(new DomainError("audience_welcome_not_found", "common-error-not-found"));
      }
      changed(tenant, channelId, "welcomeRemoved", position);
      return ok(undefined);
    },

    async previewWelcome(tenant, channelId, position) {
      const screen = await loadScreen(tenant, channelId);
      if (!screen.ok) return screen;
      const welcome = screen.value.welcomes.find((row) => row.position === position);
      if (!welcome) {
        return err(new DomainError("audience_welcome_not_found", "common-error-not-found"));
      }
      await sendWelcomeMessage(deps, {
        botId: tenant.botId,
        chatId: tenant.actorTelegramId,
        channelNumber: screen.value.channel.number,
        position: welcome.position,
        startButtonEnabled: screen.value.settings.startButtonEnabled,
        languageCode: null,
        content: welcome.content,
      });
      return ok(undefined);
    },
  };
}
