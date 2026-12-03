import type { TenantDirectory } from "../modules/channels/index.js";
import type { TenantsModule } from "../modules/tenants/index.js";

/** Adapts the tenants module public API to what other modules need. */
export function createTenantDirectory(tenants: TenantsModule): TenantDirectory {
  return {
    listTenantAdminIds: (tenantId) => tenants.listTenantAdminIds(tenantId),
    getUserLocale: (telegramUserId) => tenants.getUserLocale(telegramUserId),
    describeUser: (telegramUserId) => tenants.describeUser(telegramUserId),
    getDisplayNames: (telegramUserIds) => tenants.getDisplayNames(telegramUserIds),
    nextTenantNumber: (db, tenantId, kind) => tenants.nextTenantNumber(db, tenantId, kind),
  };
}
