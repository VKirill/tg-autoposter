import { createHash, randomBytes } from "node:crypto";

import { DAY_MS } from "../../../shared/index.js";

/** 16 random bytes in base64url: 22 characters, safe for a `/start` payload. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;
export const INVITE_TTL_MS = 7 * DAY_MS;

export function createInviteToken(): string {
  return randomBytes(16).toString("base64url");
}

/** Only this hash is stored; the token lives in the invite link alone. */
export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function inviteExpiresAt(now: Date): Date {
  return new Date(now.getTime() + INVITE_TTL_MS);
}
