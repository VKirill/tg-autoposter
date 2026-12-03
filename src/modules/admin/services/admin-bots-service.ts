import { GrammyError } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError, type BotRegistry } from "../../../infrastructure/telegram/index.js";
import type { AdminBotRow, TenantsModule } from "../../tenants/index.js";

export interface AdminBotsServiceDeps {
  readonly tenants: TenantsModule;
  readonly registry: BotRegistry;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly supportUrl?: string;
}

export const ADMIN_BOTS_PAGE_SIZE = 10;

/** Instance-admin bot and tenant actions plus owner notices through the primary bot. */
export function createAdminBotsService(deps: AdminBotsServiceDeps) {
  const log = deps.logger.child({ component: "admin-bots" });

  async function notifyOwners(
    tenantId: string,
    key: string,
    params: I18nParams = {},
  ): Promise<void> {
    const primary = await deps.tenants.instance.getPrimaryBot();
    const api = primary ? await deps.registry.getApi(primary.id) : null;
    if (!api) return;
    const support: InlineKeyboardMarkup | undefined = deps.supportUrl
      ? {
          inline_keyboard: [
            [
              {
                text: deps.i18n.t(deps.i18n.defaultLocale, "admin-button-support"),
                url: deps.supportUrl,
              },
            ],
          ],
        }
      : undefined;
    for (const telegramUserId of await deps.tenants.instanceQueries.listTenantOwnerIds(tenantId)) {
      const locale = await deps.tenants.getUserLocale(telegramUserId);
      const markup: InlineKeyboardMarkup | undefined = deps.supportUrl
        ? {
            inline_keyboard: [
              [{ text: deps.i18n.t(locale, "admin-button-support"), url: deps.supportUrl }],
            ],
          }
        : support;
      try {
        await api.sendMessage(
          telegramUserId,
          deps.i18n.t(locale, key, params),
          markup ? { reply_markup: markup } : {},
        );
      } catch (error) {
        if (error instanceof GrammyError && error.error_code === 403) {
          log.debug({ tenantId, telegramUserId }, "owner notice not delivered");
        } else {
          log.warn(
            { tenantId, telegramUserId, telegram: describeTelegramError(error) },
            "owner notice failed",
          );
        }
      }
    }
  }

  async function changedBot(botId: string): Promise<AdminBotRow | null> {
    return deps.tenants.instanceQueries.getBot(botId);
  }

  return {
    listBots(page: number) {
      return deps.tenants.instanceQueries.listBots({
        offset: Math.max(0, page) * ADMIN_BOTS_PAGE_SIZE,
        limit: ADMIN_BOTS_PAGE_SIZE,
      });
    },

    getBot(botId: string) {
      return deps.tenants.instanceQueries.getBot(botId);
    },

    async disableBot(botId: string, adminId: number) {
      const before = await changedBot(botId);
      const updated = await deps.tenants.bots.disableBot(botId, adminId);
      await notifyOwners(updated.tenantId, "admin-notice-bot-disabled", {
        username: before?.username ?? updated.username,
      });
      return updated;
    },

    async enableBot(botId: string, adminId: number) {
      const before = await changedBot(botId);
      const updated = await deps.tenants.bots.enableBot(botId, adminId);
      await notifyOwners(updated.tenantId, "admin-notice-bot-enabled", {
        username: before?.username ?? updated.username,
      });
      return updated;
    },

    async disableTenant(tenantId: string, adminId: number) {
      const result = await deps.tenants.bots.setTenantStatus(tenantId, "disabled", adminId);
      await notifyOwners(tenantId, "admin-notice-tenant-disabled");
      return result;
    },

    async enableTenant(tenantId: string, adminId: number) {
      const result = await deps.tenants.bots.setTenantStatus(tenantId, "active", adminId);
      await notifyOwners(tenantId, "admin-notice-tenant-enabled");
      return result;
    },
  };
}

export type AdminBotsService = ReturnType<typeof createAdminBotsService>;
