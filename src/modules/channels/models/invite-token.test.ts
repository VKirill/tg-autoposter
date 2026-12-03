import { describe, expect, it } from "vitest";

import {
  INVITE_TOKEN_PATTERN,
  createInviteToken,
  hashInviteToken,
  inviteExpiresAt,
} from "./invite-token.js";

describe("invite token", () => {
  it("is 22 base64url characters and random", () => {
    const first = createInviteToken();
    const second = createInviteToken();
    expect(first).toMatch(INVITE_TOKEN_PATTERN);
    expect(second).toMatch(INVITE_TOKEN_PATTERN);
    expect(first).not.toBe(second);
  });

  it("hashes to a stable 64-char hex string", () => {
    const token = createInviteToken();
    expect(hashInviteToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInviteToken(token)).toBe(hashInviteToken(token));
  });

  it("expires seven days later", () => {
    expect(inviteExpiresAt(new Date(0)).toISOString()).toBe("1970-01-08T00:00:00.000Z");
  });
});
