import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { DomainError, err, ok, type Result, type TenantContext } from "../../../shared/index.js";
import { normalizeChannelSettings, type ChannelSettings } from "../models/channel-settings.js";
import type { Permission } from "../models/permissions.js";
import { channelRepository } from "../repositories/channel-repository.js";

export interface ChannelSettingsPatch {
  readonly requireErid?: boolean;
  /** `null` removes the custom template. */
  readonly adLabelTemplate?: string | null;
}

export interface ChannelSettingsService {
  getChannelSettings(tenantId: string, channelId: string): Promise<ChannelSettings>;
  updateChannelSettings(
    ctx: TenantContext,
    channelId: string,
    patch: ChannelSettingsPatch,
  ): Promise<Result<ChannelSettings, DomainError>>;
}

export interface ChannelSettingsServiceDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly requirePermission: (
    tenant: TenantContext,
    channelId: string,
    permission: Permission,
  ) => Promise<Result<unknown, DomainError>>;
}

const notFound = () => new DomainError("channel_not_found", "channels-error-not-found");
const forbidden = () =>
  new DomainError("permission_forbidden", "channels-error-forbidden", {
    permission: "manage_channel",
  });

/** Reads and updates the per-channel JSON settings owned by the channels module. */
export function createChannelSettingsService(
  deps: ChannelSettingsServiceDeps,
): ChannelSettingsService {
  const log = deps.logger.child({ component: "channel-settings" });

  return {
    async getChannelSettings(tenantId, channelId) {
      const row = await channelRepository.findById(deps.db, tenantId, channelId);
      if (!row) throw notFound();
      return normalizeChannelSettings(row.settings);
    },

    async updateChannelSettings(ctx, channelId, patch) {
      const permitted = await deps.requirePermission(ctx, channelId, "manage_channel");
      if (!permitted.ok) return err(forbidden());

      const updated = await deps.db.transaction(async (tx) => {
        const row = await channelRepository.findByIdForUpdate(tx, ctx.tenantId, channelId);
        if (!row) return null;
        const current = normalizeChannelSettings(row.settings);
        const merged: { requireErid: boolean; adLabelTemplate?: string } = {
          requireErid: patch.requireErid ?? current.requireErid,
        };
        const template =
          patch.adLabelTemplate === null
            ? undefined
            : (patch.adLabelTemplate ?? current.adLabelTemplate);
        if (template !== undefined) merged.adLabelTemplate = template;
        await channelRepository.replaceSettings(tx, ctx.tenantId, channelId, merged);
        return normalizeChannelSettings(merged);
      });
      if (!updated) return err(notFound());
      log.info(
        { tenantId: ctx.tenantId, botId: ctx.botId, channelId, keys: Object.keys(patch) },
        "channel settings updated",
      );
      return ok(updated);
    },
  };
}
