import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { DomainError, err, ok, type Result, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import { validateWatermarkSettings, type WatermarkSettings } from "../models/watermark-settings.js";
import type { TemplateProfile } from "../models/template-values.js";
import { templateRepository } from "../repositories/template-repository.js";

export interface WatermarkSettingsService {
  /** System read: no actor permission, still tenant-scoped. */
  getWatermark(
    tenantId: string,
    channelId: string,
    profile: TemplateProfile,
  ): Promise<WatermarkSettings | null>;
  setWatermark(
    ctx: TenantContext,
    channelId: string,
    profile: TemplateProfile,
    settings: WatermarkSettings | null,
  ): Promise<Result<WatermarkSettings | null, DomainError>>;
}

export interface WatermarkSettingsServiceDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "requirePermission">;
  readonly logger: Logger;
}

/** Watermark settings live on the channel template row owned by this module. */
export function createWatermarkSettingsService(
  deps: WatermarkSettingsServiceDeps,
): WatermarkSettingsService {
  const log = deps.logger.child({ component: "watermark-settings" });
  return {
    async getWatermark(tenantId, channelId, profile) {
      const row = await templateRepository.find(deps.db, { tenantId, channelId, profile });
      if (!row?.watermark) return null;
      const valid = validateWatermarkSettings(row.watermark);
      if (!valid.ok) {
        log.warn({ tenantId, channelId, profile }, "stored watermark ignored as invalid");
        return null;
      }
      return valid.value;
    },

    async setWatermark(ctx, channelId, profile, settings) {
      const allowed = await deps.channels.requirePermission(ctx, channelId, "manage_templates");
      if (!allowed.ok) {
        return err(new DomainError("template_forbidden", "templates-forbidden"));
      }
      if (settings !== null) {
        const valid = validateWatermarkSettings(settings);
        if (!valid.ok) return valid;
      }
      await templateRepository.upsert(
        deps.db,
        { tenantId: ctx.tenantId, channelId, profile },
        { watermark: settings },
      );
      log.info(
        {
          tenantId: ctx.tenantId,
          botId: ctx.botId,
          channelId,
          profile,
          kind: settings?.kind ?? "none",
        },
        "watermark settings changed",
      );
      return ok(settings);
    },
  };
}
