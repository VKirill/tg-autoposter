import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotRecordView } from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import { tenantRepository } from "../repositories/tenant-repository.js";

/** Channel team lookup, registered by the channels module (Phase 3). */
export interface MemberResolver {
  resolve(input: {
    tenantId: string;
    botId: string;
    telegramUserId: number;
  }): Promise<{ role: "admin" | "editor" | "author" } | null>;
}

export interface AccessService {
  /** Owner/admin of the tenant, or a channel member from the resolver; otherwise null. */
  resolveTenantContext(
    record: BotRecordView,
    telegramUserId: number,
  ): Promise<TenantContext | null>;
  registerMemberResolver(resolver: MemberResolver): void;
}

export function createAccessService(deps: {
  readonly db: Database;
  readonly logger: Logger;
}): AccessService {
  const log = deps.logger.child({ component: "access" });
  let memberResolver: MemberResolver | undefined;

  return {
    async resolveTenantContext(record, telegramUserId) {
      const base = { tenantId: record.tenantId, botId: record.id, actorTelegramId: telegramUserId };
      const role = await tenantRepository.findUserRole(deps.db, record.tenantId, telegramUserId);
      if (role) return { ...base, role };
      const member = await memberResolver?.resolve({
        tenantId: record.tenantId,
        botId: record.id,
        telegramUserId,
      });
      return member ? { ...base, role: member.role } : null;
    },

    registerMemberResolver(resolver) {
      if (memberResolver) throw new Error("member resolver already registered");
      memberResolver = resolver;
      log.debug("member resolver registered");
    },
  };
}
