import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Per-bot webhook secrets. The secret appears in the webhook URL path and as
 * Telegram's `secret_token`; the database stores only its sha256 hex digest.
 */
const HASH_HEX = /^[0-9a-f]{64}$/;

/** 32 random bytes, base64url (43 chars, valid as Telegram `secret_token`). */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** sha256 hex digest (64 chars). */
export function hashWebhookSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Constant-time check of `secret` against a stored digest; false for malformed input. */
export function verifyWebhookSecret(secret: string, expectedHashHex: string): boolean {
  if (secret.length === 0 || !HASH_HEX.test(expectedHashHex)) return false;
  const actual = createHash("sha256").update(secret, "utf8").digest();
  const expected = Buffer.from(expectedHashHex, "hex");
  return timingSafeEqual(actual, expected);
}
