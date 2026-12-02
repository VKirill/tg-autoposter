/** Roles a Telegram user can hold inside a tenant or a channel team. */
export const TENANT_ROLES = ["owner", "admin", "editor", "author"] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

/**
 * Who acts and under which bot. Every service method and repository call is
 * scoped by this value, so one tenant can never read another tenant's rows.
 */
export interface TenantContext {
  /** `tenants.id` (uuid). */
  readonly tenantId: string;
  /** `bots.id` (uuid) the update or job runs under. */
  readonly botId: string;
  /** Telegram user id of the acting user; 0 for system jobs. */
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

/** Fields safe to put on every log line of an update handler or job. */
export function tenantLogContext(ctx: TenantContext): { tenantId: string; botId: string } {
  return { tenantId: ctx.tenantId, botId: ctx.botId };
}
