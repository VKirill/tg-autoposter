import type { Database } from "../../../infrastructure/db/index.js";
import {
  isLocale,
  type I18n,
  type I18nParams,
  type Locale,
} from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError, type BotRegistry } from "../../../infrastructure/telegram/index.js";
import { telegramUserRepository } from "../repositories/telegram-user-repository.js";
import { tenantRepository } from "../repositories/tenant-repository.js";
import type { InstanceService } from "./instance-service.js";

export interface OwnerNotifier {
  notifyOwner(
    tenantId: string,
    key: string,
    params?: I18nParams,
  ): Promise<"sent" | "skipped" | "failed">;
}

/** Messages a tenant owner through the primary bot, in the owner's language. */
export function createOwnerNotifier(deps: {
  readonly db: Database;
  readonly i18n: I18n;
  readonly registry: BotRegistry;
  readonly instance: InstanceService;
  readonly defaultLocale: Locale;
  readonly logger: Logger;
}): OwnerNotifier {
  const log = deps.logger.child({ component: "owner-notifier" });
  return {
    async notifyOwner(tenantId, key, params) {
      const tenant = await tenantRepository.findById(deps.db, tenantId);
      const ownerId = tenant?.ownerTelegramUserId ?? null;
      if (ownerId === null) {
        log.warn({ tenantId, key, reason: "no_owner" }, "owner notification skipped");
        return "skipped";
      }
      const primary = await deps.instance.getPrimaryBot();
      const api = primary ? await deps.registry.getApi(primary.id) : null;
      if (!api) {
        log.warn({ tenantId, key, reason: "no_primary_bot" }, "owner notification skipped");
        return "skipped";
      }
      const user = await telegramUserRepository.findById(deps.db, ownerId);
      const locale = isLocale(user?.language) ? user.language : deps.defaultLocale;
      try {
        await api.sendMessage(ownerId, deps.i18n.t(locale, key, params));
      } catch (error) {
        const summary = describeTelegramError(error);
        log.warn(
          { tenantId, key, errorCode: summary.errorCode, telegram: summary },
          "owner notification failed",
        );
        return "failed";
      }
      log.info({ tenantId, key }, "owner notified");
      return "sent";
    },
  };
}
