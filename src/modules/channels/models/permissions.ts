import { MEMBER_ROLES, type MemberRole } from "./channel-kind.js";

export { MEMBER_ROLES, type MemberRole };

/**
 * Team permissions. The array index is used in callback data
 * (`tm|<n>|p.<userId>.<idx>`), so entries may only be appended, never reordered.
 */
export const PERMISSIONS = [
  "create",
  "schedule",
  "publish_now",
  "edit_any",
  "delete",
  "manage_templates",
  "manage_channel",
  "view_stats",
  "manage_ads",
  "manage_team",
  "broadcast",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Tenant roles (`owner`, `admin`) act with every permission on every channel of the bot. */
export type EffectiveRole = "owner" | "admin" | "editor" | "author";

/**
 * `admin` exists at two levels: a tenant admin manages every channel of the bot,
 * a channel admin only one channel's team. `scope` keeps them apart.
 */
export interface ActorRole {
  readonly role: EffectiveRole;
  readonly scope: "tenant" | "channel";
}

export const ROLE_RANK: Readonly<Record<EffectiveRole, number>> = {
  author: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

export type PermissionOverrides = Readonly<Partial<Record<Permission, boolean>>>;

const ALL: ReadonlySet<Permission> = new Set(PERMISSIONS);

export const ROLE_DEFAULTS: Readonly<Record<MemberRole, ReadonlySet<Permission>>> = {
  admin: ALL,
  editor: new Set(PERMISSIONS.filter((p) => p !== "manage_team" && p !== "manage_channel")),
  author: new Set<Permission>(["create", "schedule"]),
};

export function allPermissions(): ReadonlySet<Permission> {
  return ALL;
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** Role defaults with per-member overrides applied. */
export function effectivePermissions(
  role: MemberRole,
  overrides: PermissionOverrides,
): ReadonlySet<Permission> {
  const result = new Set(ROLE_DEFAULTS[role]);
  for (const permission of PERMISSIONS) {
    const value = overrides[permission];
    if (value === true) result.add(permission);
    if (value === false) result.delete(permission);
  }
  return result;
}

export function hasPermission(
  role: MemberRole,
  overrides: PermissionOverrides,
  permission: Permission,
): boolean {
  return effectivePermissions(role, overrides).has(permission);
}

/**
 * Flips one permission and returns the new overrides; an override equal to
 * the role default is dropped so role changes stay predictable.
 */
export function togglePermissionOverride(
  role: MemberRole,
  overrides: PermissionOverrides,
  permission: Permission,
): PermissionOverrides {
  const next = !hasPermission(role, overrides, permission);
  const result: Partial<Record<Permission, boolean>> = { ...overrides };
  if (next === ROLE_DEFAULTS[role].has(permission)) {
    delete result[permission];
  } else {
    result[permission] = next;
  }
  return result;
}

/**
 * Who may change whom. Tenant owner and admin manage anyone; a channel admin
 * (with `manage_team`) manages editors and authors only.
 *
 * Ownership rule enforced by posts (Phase 4): an author schedules only own
 * posts and never publishes immediately; posts by others need `edit_any`.
 */
export function canManageMember(actor: ActorRole, target: MemberRole): boolean {
  if (actor.scope === "tenant") return true;
  return actor.role === "admin" && target !== "admin";
}
