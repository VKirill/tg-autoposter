import { describe, expect, it } from "vitest";

import {
  MEMBER_ROLES,
  PERMISSIONS,
  canManageMember,
  effectivePermissions,
  hasPermission,
  togglePermissionOverride,
  type ActorRole,
  type MemberRole,
  type Permission,
} from "./permissions.js";

const EXPECTED: Record<MemberRole, readonly Permission[]> = {
  admin: PERMISSIONS,
  editor: PERMISSIONS.filter((p) => p !== "manage_team" && p !== "manage_channel"),
  author: ["create", "schedule"],
};

describe("permissions", () => {
  it("keeps the append-only order used in callback data", () => {
    expect(PERMISSIONS).toEqual([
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
    ]);
  });

  const matrix = MEMBER_ROLES.flatMap((role) =>
    PERMISSIONS.map(
      (permission) => [role, permission, EXPECTED[role].includes(permission)] as const,
    ),
  );

  it.each(matrix)("%s / %s → %s", (role, permission, allowed) => {
    expect(hasPermission(role, {}, permission)).toBe(allowed);
  });

  it("applies overrides on and off", () => {
    expect(hasPermission("author", { publish_now: true }, "publish_now")).toBe(true);
    expect(hasPermission("admin", { delete: false }, "delete")).toBe(false);
    expect(
      effectivePermissions("editor", { broadcast: false, manage_team: true }).has("broadcast"),
    ).toBe(false);
  });

  it("toggling twice returns to the role default without a stored override", () => {
    const once = togglePermissionOverride("author", {}, "view_stats");
    expect(once).toEqual({ view_stats: true });
    expect(togglePermissionOverride("author", once, "view_stats")).toEqual({});
    expect(togglePermissionOverride("admin", {}, "delete")).toEqual({ delete: false });
  });
});

describe("canManageMember", () => {
  const actors: [string, ActorRole][] = [
    ["owner", { role: "owner", scope: "tenant" }],
    ["tenant admin", { role: "admin", scope: "tenant" }],
    ["channel admin", { role: "admin", scope: "channel" }],
    ["editor", { role: "editor", scope: "channel" }],
    ["author", { role: "author", scope: "channel" }],
  ];
  const expected: Record<string, Record<MemberRole, boolean>> = {
    owner: { admin: true, editor: true, author: true },
    "tenant admin": { admin: true, editor: true, author: true },
    "channel admin": { admin: false, editor: true, author: true },
    editor: { admin: false, editor: false, author: false },
    author: { admin: false, editor: false, author: false },
  };
  const rows = actors.flatMap(([name, actor]) =>
    MEMBER_ROLES.map((target) => [name, actor, target, expected[name]?.[target]] as const),
  );

  it.each(rows)("%s → %s target %s: %s", (_name, actor, target, allowed) => {
    expect(canManageMember(actor, target)).toBe(allowed);
  });
});
