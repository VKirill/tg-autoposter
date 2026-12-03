import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  DomainError,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import { createInviteToken, hashInviteToken, inviteExpiresAt } from "../models/invite-token.js";
import {
  PERMISSIONS,
  ROLE_RANK,
  allPermissions,
  canManageMember,
  effectivePermissions,
  togglePermissionOverride,
  type ActorRole,
  type EffectiveRole,
  type MemberRole,
  type Permission,
  type PermissionOverrides,
} from "../models/permissions.js";
import { channelRepository } from "../repositories/channel-repository.js";
import { inviteRepository } from "../repositories/invite-repository.js";
import { memberRepository } from "../repositories/member-repository.js";
import type { ChannelRow } from "../schema.js";
import type { BotApiProvider, ChannelView, TenantDirectory } from "../types.js";
import { toChannelView, type AdderCheck } from "./channel-service.js";

export interface EffectiveAccess extends ActorRole {
  readonly permissions: ReadonlySet<Permission>;
}

export interface TeamMemberView {
  readonly telegramUserId: number;
  readonly role: EffectiveRole;
  /** `tenant` rows (owner, tenant admins) are shown but never edited here. */
  readonly scope: "tenant" | "channel";
  readonly permissions: ReadonlySet<Permission>;
  readonly overrides: PermissionOverrides;
}

export interface AcceptedInvite {
  readonly channels: readonly ChannelView[];
  readonly role: MemberRole;
  readonly invitedBy: number;
}

/** Task 12 contract: the user's highest channel role on this bot, or `null`. */
export interface ChannelMemberResolver {
  resolve(input: {
    tenantId: string;
    botId: string;
    telegramUserId: number;
  }): Promise<{ role: MemberRole } | null>;
}

export interface TeamService {
  getEffectiveRole(tenant: TenantContext, channelId: string): Promise<EffectiveAccess | null>;
  requirePermission(
    tenant: TenantContext,
    channelId: string,
    permission: Permission,
  ): Promise<Result<EffectiveRole, DomainError>>;
  listChannelsWithPermission(
    tenant: TenantContext,
    permission: Permission,
  ): Promise<readonly ChannelView[]>;
  hasAnyPermission(tenant: TenantContext, permission: Permission): Promise<boolean>;
  /** Tenant admins see every channel of the bot; members see their active channels. */
  listVisibleChannels(tenant: TenantContext): Promise<readonly ChannelView[]>;
  createInvite(
    tenant: TenantContext,
    input: { channelId: string | null; role: MemberRole },
  ): Promise<Result<{ link: string; expiresAt: Date }, DomainError>>;
  acceptInvite(input: {
    tenantId: string;
    botId: string;
    telegramUserId: number;
    token: string;
  }): Promise<Result<AcceptedInvite, DomainError>>;
  listMembers(tenant: TenantContext, channelId: string): Promise<readonly TeamMemberView[]>;
  /** Owner and tenant admins (for the "all channels" screen). */
  listTenantAdmins(tenant: TenantContext): Promise<readonly TeamMemberView[]>;
  setRole(
    tenant: TenantContext,
    channelId: string,
    telegramUserId: number,
    role: MemberRole,
  ): Promise<Result<void, DomainError>>;
  togglePermission(
    tenant: TenantContext,
    channelId: string,
    telegramUserId: number,
    permissionIndex: number,
  ): Promise<Result<void, DomainError>>;
  removeMember(
    tenant: TenantContext,
    channelId: string,
    telegramUserId: number,
  ): Promise<Result<void, DomainError>>;
  readonly memberResolver: ChannelMemberResolver;
  /** `connectChat` trust: `manage_channel` in any active channel of the bot. */
  readonly adderCheck: AdderCheck;
}

export interface TeamServiceDeps {
  readonly db: Database;
  readonly getBotApi: BotApiProvider;
  readonly directory: TenantDirectory;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function isTenantRole(role: string): role is "owner" | "admin" {
  return role === "owner" || role === "admin";
}

const forbidden = (permission: string) =>
  new DomainError("permission_forbidden", "channels-error-forbidden", { permission });
const notFound = () => new DomainError("channel_not_found", "channels-error-not-found");
const inviteInvalid = () => new DomainError("invite_invalid", "channels-invite-invalid");

export function createTeamService(deps: TeamServiceDeps): TeamService {
  const { db, directory } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "team-service" });

  /** The tenant's channel on the acting bot. */
  async function channelOf(tenant: TenantContext, channelId: string): Promise<ChannelRow | null> {
    const row = await channelRepository.findById(db, tenant.tenantId, channelId);
    return row && row.botId === tenant.botId ? row : null;
  }

  async function accessFor(
    tenant: TenantContext,
    channel: ChannelRow,
  ): Promise<EffectiveAccess | null> {
    if (isTenantRole(tenant.role)) {
      return { role: tenant.role, scope: "tenant", permissions: allPermissions() };
    }
    if (!channel.isActive) return null;
    const member = await memberRepository.findMember(
      db,
      tenant.tenantId,
      channel.id,
      tenant.actorTelegramId,
    );
    if (!member) return null;
    return {
      role: member.role,
      scope: "channel",
      permissions: effectivePermissions(member.role, member.permissions),
    };
  }

  /** Checks `manage_team` and the actor/target rule; returns the target's role. */
  async function authorizeChange(
    tenant: TenantContext,
    channelId: string,
    telegramUserId: number,
  ): Promise<Result<{ actor: EffectiveAccess; target: MemberRole }, DomainError>> {
    const channel = await channelOf(tenant, channelId);
    if (!channel) return err(notFound());
    const actor = await accessFor(tenant, channel);
    if (!actor?.permissions.has("manage_team")) return err(forbidden("manage_team"));
    if (telegramUserId === tenant.actorTelegramId) {
      return err(new DomainError("team_self_change", "team-self-change"));
    }
    const member = await memberRepository.findMember(
      db,
      tenant.tenantId,
      channelId,
      telegramUserId,
    );
    if (!member) return err(new DomainError("team_member_not_found", "common-error-not-found"));
    if (!canManageMember(actor, member.role)) {
      return err(new DomainError("team_member_forbidden", "team-member-forbidden"));
    }
    return ok({ actor, target: member.role });
  }

  async function tenantAdminViews(tenantId: string): Promise<TeamMemberView[]> {
    const tenant = await directory.listTenantAdminIds(tenantId);
    return tenant.map((telegramUserId) => ({
      telegramUserId,
      role: "admin",
      scope: "tenant",
      permissions: allPermissions(),
      overrides: {},
    }));
  }

  const service: TeamService = {
    async getEffectiveRole(tenant, channelId) {
      const channel = await channelOf(tenant, channelId);
      return channel ? accessFor(tenant, channel) : null;
    },

    async requirePermission(tenant, channelId, permission) {
      const channel = await channelOf(tenant, channelId);
      if (!channel) return err(notFound());
      const access = await accessFor(tenant, channel);
      const allowed = access?.permissions.has(permission) ?? false;
      log.debug({ channelId, permission, allowed }, "permission check");
      if (!access || !allowed) return err(forbidden(permission));
      return ok(access.role);
    },

    async listChannelsWithPermission(tenant, permission) {
      const rows = await channelRepository.listByBot(db, tenant.tenantId, tenant.botId, {
        activeOnly: true,
      });
      if (isTenantRole(tenant.role)) return rows.map(toChannelView);
      const memberships = await memberRepository.listMembershipsOfUser(
        db,
        tenant.tenantId,
        tenant.botId,
        tenant.actorTelegramId,
      );
      return memberships
        .filter(({ member }) =>
          effectivePermissions(member.role, member.permissions).has(permission),
        )
        .map(({ channel }) => toChannelView(channel));
    },

    async hasAnyPermission(tenant, permission) {
      if (isTenantRole(tenant.role)) return true;
      return (await service.listChannelsWithPermission(tenant, permission)).length > 0;
    },

    async listVisibleChannels(tenant) {
      if (isTenantRole(tenant.role)) {
        const rows = await channelRepository.listByBot(db, tenant.tenantId, tenant.botId, {
          activeOnly: false,
        });
        return rows.map(toChannelView);
      }
      const memberships = await memberRepository.listMembershipsOfUser(
        db,
        tenant.tenantId,
        tenant.botId,
        tenant.actorTelegramId,
      );
      return memberships.map(({ channel }) => toChannelView(channel));
    },

    async createInvite(tenant, input) {
      if (input.channelId === null) {
        if (!isTenantRole(tenant.role)) return err(forbidden("manage_team"));
      } else {
        const channel = await channelOf(tenant, input.channelId);
        if (!channel) return err(notFound());
        const actor = await accessFor(tenant, channel);
        if (!actor?.permissions.has("manage_team")) return err(forbidden("manage_team"));
        if (!canManageMember(actor, input.role)) {
          return err(new DomainError("team_member_forbidden", "team-member-forbidden"));
        }
      }
      const handle = await deps.getBotApi(tenant.botId);
      if (!handle) return err(notFound());
      const token = createInviteToken();
      const expiresAt = inviteExpiresAt(clock.now());
      await inviteRepository.insertInvite(db, {
        tenantId: tenant.tenantId,
        channelId: input.channelId,
        botId: tenant.botId,
        role: input.role,
        tokenHash: hashInviteToken(token),
        expiresAt,
        maxUses: 1,
        createdBy: tenant.actorTelegramId,
      });
      log.info(
        {
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          channelId: input.channelId,
          role: input.role,
          expiresAt,
        },
        "team invite created",
      );
      return ok({ link: `https://t.me/${handle.username}?start=join_${token}`, expiresAt });
    },

    async acceptInvite(input) {
      const { tenantId, botId, telegramUserId } = input;
      const reject = (reason: string, error = inviteInvalid()) => {
        log.warn({ tenantId, botId, reason }, "team invite rejected");
        return err(error);
      };
      const invite = await inviteRepository.findByTokenHash(db, hashInviteToken(input.token));
      const now = clock.now();
      if (!invite) return reject("not_found");
      if (invite.botId !== botId || invite.tenantId !== tenantId) return reject("wrong_bot");
      if (invite.revokedAt) return reject("revoked");
      if (invite.expiresAt <= now) return reject("expired");
      if (invite.usedCount >= invite.maxUses) return reject("used");
      if ((await directory.listTenantAdminIds(tenantId)).includes(telegramUserId)) {
        return reject(
          "already_owner",
          new DomainError("invite_already_owner", "team-already-owner"),
        );
      }

      const channels = await db.transaction(async (tx) => {
        const targets = invite.channelId
          ? [await channelRepository.findById(tx, tenantId, invite.channelId)].filter(
              (row): row is ChannelRow => row !== null && row.isActive,
            )
          : await channelRepository.listByBot(tx, tenantId, botId, { activeOnly: true });
        if (targets.length === 0) return null;
        if (!(await inviteRepository.consumeInvite(tx, invite.id, now))) return null;
        for (const channel of targets) {
          const existing = await memberRepository.findMember(
            tx,
            tenantId,
            channel.id,
            telegramUserId,
          );
          if (existing && ROLE_RANK[existing.role] >= ROLE_RANK[invite.role]) continue;
          await memberRepository.upsertMember(tx, {
            channelId: channel.id,
            tenantId,
            telegramUserId,
            role: invite.role,
            invitedBy: invite.createdBy,
          });
        }
        return targets;
      });
      if (!channels) return reject("used_or_empty");
      log.info(
        {
          tenantId,
          botId,
          inviteId: invite.id,
          userId: telegramUserId,
          channelCount: channels.length,
        },
        "team invite accepted",
      );
      return ok({
        channels: channels.map(toChannelView),
        role: invite.role,
        invitedBy: invite.createdBy,
      });
    },

    async listMembers(tenant, channelId) {
      const channel = await channelOf(tenant, channelId);
      if (!channel) return [];
      const admins = await tenantAdminViews(tenant.tenantId);
      const adminIds = new Set(admins.map((admin) => admin.telegramUserId));
      const members = await memberRepository.listMembers(db, tenant.tenantId, channelId);
      return [
        ...admins,
        ...members
          .filter((member) => !adminIds.has(member.telegramUserId))
          .map((member): TeamMemberView => ({
            telegramUserId: member.telegramUserId,
            role: member.role,
            scope: "channel",
            permissions: effectivePermissions(member.role, member.permissions),
            overrides: member.permissions,
          })),
      ];
    },

    listTenantAdmins: (tenant) => tenantAdminViews(tenant.tenantId),

    async setRole(tenant, channelId, telegramUserId, role) {
      const check = await authorizeChange(tenant, channelId, telegramUserId);
      if (!check.ok) return check;
      if (!canManageMember(check.value.actor, role)) {
        return err(new DomainError("team_member_forbidden", "team-member-forbidden"));
      }
      await memberRepository.setRole(db, tenant.tenantId, channelId, telegramUserId, role);
      log.info({ channelId, userId: telegramUserId, action: "role", role }, "team member changed");
      return ok(undefined);
    },

    async togglePermission(tenant, channelId, telegramUserId, permissionIndex) {
      const permission = PERMISSIONS[permissionIndex];
      if (!permission) return err(new DomainError("team_bad_permission", "common-error-expired"));
      const check = await authorizeChange(tenant, channelId, telegramUserId);
      if (!check.ok) return check;
      const member = await memberRepository.findMember(
        db,
        tenant.tenantId,
        channelId,
        telegramUserId,
      );
      if (!member) return err(new DomainError("team_member_not_found", "common-error-not-found"));
      const overrides = togglePermissionOverride(member.role, member.permissions, permission);
      await memberRepository.setPermissions(
        db,
        tenant.tenantId,
        channelId,
        telegramUserId,
        overrides,
      );
      log.info(
        { channelId, userId: telegramUserId, action: "permission", role: member.role, permission },
        "team member changed",
      );
      return ok(undefined);
    },

    async removeMember(tenant, channelId, telegramUserId) {
      const check = await authorizeChange(tenant, channelId, telegramUserId);
      if (!check.ok) return check;
      await memberRepository.removeMember(db, tenant.tenantId, channelId, telegramUserId);
      log.info(
        { channelId, userId: telegramUserId, action: "remove", role: check.value.target },
        "team member changed",
      );
      return ok(undefined);
    },

    memberResolver: {
      async resolve({ tenantId, botId, telegramUserId }) {
        const memberships = await memberRepository.listMembershipsOfUser(
          db,
          tenantId,
          botId,
          telegramUserId,
        );
        let best: MemberRole | null = null;
        for (const { member } of memberships) {
          if (!best || ROLE_RANK[member.role] > ROLE_RANK[best]) best = member.role;
        }
        return best ? { role: best } : null;
      },
    },

    async adderCheck({ tenantId, botId, telegramUserId }) {
      const memberships = await memberRepository.listMembershipsOfUser(
        db,
        tenantId,
        botId,
        telegramUserId,
      );
      return memberships.some(({ member }) =>
        effectivePermissions(member.role, member.permissions).has("manage_channel"),
      );
    },
  };
  return service;
}
