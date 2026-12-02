import { describe, expect, it } from "vitest";

import { decidePrimaryAccess, type PrimaryAccessDecision } from "./primary-access.js";

const ADMIN = 1;
const OTHER = 2;

describe("decidePrimaryAccess", () => {
  it.each<[string, boolean, readonly number[], number | null, number, PrimaryAccessDecision]>([
    ["1: self-hosted, listed admin", false, [ADMIN], null, ADMIN, "admin"],
    ["2: self-hosted, not listed", false, [ADMIN], null, OTHER, "private"],
    ["3: self-hosted, no admins, unclaimed", false, [], null, OTHER, "claim"],
    ["4: self-hosted, no admins, claimed by someone else", false, [], ADMIN, OTHER, "private"],
    ["5: hosted, listed admin", true, [ADMIN], null, ADMIN, "admin"],
    ["6: hosted, not listed", true, [ADMIN], null, OTHER, "onboarding"],
    ["7: hosted, no admins", true, [], null, OTHER, "onboarding"],
    ["claimed owner opens again", false, [], ADMIN, ADMIN, "admin"],
  ])("row %s", (_name, hostedMode, adminIds, claimedOwnerId, userId, expected) => {
    expect(decidePrimaryAccess({ hostedMode, adminIds, claimedOwnerId, userId })).toBe(expected);
  });
});
