import { createHmac, timingSafeEqual } from "node:crypto";

import { err, ok, type Result } from "../../shared/index.js";

/** HMAC-signed expiring tokens for public, unguessable media URLs. */
export interface SignedTokenCodec {
  sign(payload: string, expiresAt: Date): string;
  verify(token: string, now: Date): Result<string, "invalid" | "expired">;
}

const SIGNATURE_CHARS = 22;

function hmac(key: Uint8Array, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function signature(key: Uint8Array, payloadPart: string, expiresPart: string): string {
  return hmac(key, `${payloadPart}.${expiresPart}`).toString("base64url").slice(0, SIGNATURE_CHARS);
}

/**
 * Tokens are `base64url(payload).base36(expiry).base64url(signature)`.
 * The purpose is part of the derived key, so a token of another use case is invalid.
 */
export function createSignedTokenCodec(secretKey: Uint8Array, purpose: string): SignedTokenCodec {
  const derived = hmac(secretKey, `signed-token:${purpose}`);

  return {
    sign(payload, expiresAt) {
      const payloadPart = Buffer.from(payload, "utf8").toString("base64url");
      const expiresPart = Math.floor(expiresAt.getTime() / 1000).toString(36);
      return `${payloadPart}.${expiresPart}.${signature(derived, payloadPart, expiresPart)}`;
    },

    verify(token, now) {
      const parts = token.split(".");
      if (parts.length !== 3) return err("invalid");
      const [payloadPart = "", expiresPart = "", givenPart = ""] = parts;
      if (!/^\d+$/.test(String(Math.floor(Number.parseInt(expiresPart, 36))))) {
        return err("invalid");
      }
      const expiresSeconds = Number.parseInt(expiresPart, 36);
      if (!Number.isSafeInteger(expiresSeconds) || expiresSeconds <= 0) return err("invalid");
      const expected = Buffer.from(signature(derived, payloadPart, expiresPart), "utf8");
      const given = Buffer.from(givenPart, "utf8");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return err("invalid");
      }
      if (now.getTime() >= expiresSeconds * 1000) return err("expired");
      try {
        return ok(Buffer.from(payloadPart, "base64url").toString("utf8"));
      } catch {
        return err("invalid");
      }
    },
  };
}
