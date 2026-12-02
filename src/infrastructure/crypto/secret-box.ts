import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Authenticated encryption for secrets at rest (bot tokens, integration keys).
 * Payload: `v1.<keyId>.<iv>.<tag>.<ciphertext>` with base64url parts.
 * This module never logs; callers log `SecretBoxError.code` only.
 */
const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export type SecretBoxErrorCode = "malformed" | "unknown_key" | "auth_failed";

export class SecretBoxError extends Error {
  readonly code: SecretBoxErrorCode;

  constructor(code: SecretBoxErrorCode, options?: ErrorOptions) {
    super(`secret box: ${code}`, options);
    this.name = "SecretBoxError";
    this.code = code;
  }
}

export interface SecretBox {
  /** 8 lowercase hex chars identifying the current key. */
  readonly keyId: string;
  encrypt(plaintext: string): string;
  /** Throws `SecretBoxError`. */
  decrypt(payload: string): string;
  /** True when the payload was encrypted with a key other than the current one. */
  needsReEncryption(payload: string): boolean;
}

/** Decodes a base64 key; throws when it is not exactly 32 bytes. Never echoes the value. */
export function parseEncryptionKey(base64: string): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== KEY_BYTES) throw new Error("invalid encryption key");
  return key;
}

/** First 8 hex chars of sha256(key). */
export function keyIdFor(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function additionalData(keyId: string): Buffer {
  return Buffer.from(`${VERSION}.${keyId}`, "utf8");
}

function payloadKeyId(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 5 || parts[0] !== VERSION) throw new SecretBoxError("malformed");
  return parts[1] ?? "";
}

export function createSecretBox(options: { key: Buffer; previousKey?: Buffer }): SecretBox {
  if (options.key.length !== KEY_BYTES) throw new Error("invalid encryption key");
  const keyId = keyIdFor(options.key);
  const keys = new Map<string, Buffer>([[keyId, options.key]]);
  if (options.previousKey) {
    if (options.previousKey.length !== KEY_BYTES) throw new Error("invalid encryption key");
    const previousId = keyIdFor(options.previousKey);
    if (!keys.has(previousId)) keys.set(previousId, options.previousKey);
  }

  return {
    keyId,

    encrypt(plaintext) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, options.key, iv);
      cipher.setAAD(additionalData(keyId));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        VERSION,
        keyId,
        iv.toString("base64url"),
        tag.toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },

    decrypt(payload) {
      const id = payloadKeyId(payload);
      const key = keys.get(id);
      if (!key) throw new SecretBoxError("unknown_key");
      const [, , ivPart = "", tagPart = "", dataPart = ""] = payload.split(".");
      const iv = Buffer.from(ivPart, "base64url");
      const tag = Buffer.from(tagPart, "base64url");
      if (iv.length !== IV_BYTES || tag.length !== 16) throw new SecretBoxError("malformed");
      try {
        const decipher = createDecipheriv(ALGORITHM, key, iv);
        decipher.setAAD(additionalData(id));
        decipher.setAuthTag(tag);
        return Buffer.concat([
          decipher.update(Buffer.from(dataPart, "base64url")),
          decipher.final(),
        ]).toString("utf8");
      } catch (error) {
        throw new SecretBoxError("auth_failed", { cause: error });
      }
    },

    needsReEncryption(payload) {
      return payloadKeyId(payload) !== keyId;
    },
  };
}
