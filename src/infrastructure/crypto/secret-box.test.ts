import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { SecretBoxError, createSecretBox, keyIdFor, parseEncryptionKey } from "./secret-box.js";

const FORMAT = /^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/;
const TOKEN = "1234567890:AAEhBOweik6ad9r_QXMENQjcrGbqCr4K-ab";

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof SecretBoxError) return error.code;
    throw error;
  }
  return undefined;
}

/** Replaces one character of part `index` with a different base64url character. */
function tamper(payload: string, index: number): string {
  const parts = payload.split(".");
  const part = parts[index] ?? "";
  const replacement = part[0] === "A" ? "B" : "A";
  parts[index] = replacement + part.slice(1);
  return parts.join(".");
}

describe("createSecretBox", () => {
  const key = randomBytes(32);
  const box = createSecretBox({ key });

  it("round-trips ASCII and a bot token", () => {
    expect(box.decrypt(box.encrypt("hello"))).toBe("hello");
    expect(TOKEN).toHaveLength(46);
    expect(box.decrypt(box.encrypt(TOKEN))).toBe(TOKEN);
  });

  it("produces a different payload each time in the documented format", () => {
    const first = box.encrypt(TOKEN);
    const second = box.encrypt(TOKEN);
    expect(first).not.toBe(second);
    expect(first).toMatch(FORMAT);
    expect(first.split(".")[1]).toBe(box.keyId);
  });

  it("detects tampering with the ciphertext, tag or key id", () => {
    const payload = box.encrypt(TOKEN);
    expect(errorCode(() => box.decrypt(tamper(payload, 4)))).toBe("auth_failed");
    expect(errorCode(() => box.decrypt(tamper(payload, 3)))).toBe("auth_failed");
    const parts = payload.split(".");
    parts[1] = "00000000";
    expect(errorCode(() => box.decrypt(parts.join(".")))).toBe("unknown_key");
  });

  it("rejects malformed payloads", () => {
    const payload = box.encrypt(TOKEN);
    expect(errorCode(() => box.decrypt(payload.replace(/^v1/, "v2")))).toBe("malformed");
    expect(errorCode(() => box.decrypt(payload.split(".").slice(0, 4).join(".")))).toBe(
      "malformed",
    );
  });

  it("decrypts payloads of the previous key during rotation", () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const boxA = createSecretBox({ key: keyA });
    const payload = boxA.encrypt(TOKEN);
    const boxB = createSecretBox({ key: keyB, previousKey: keyA });

    expect(boxB.decrypt(payload)).toBe(TOKEN);
    expect(boxB.needsReEncryption(payload)).toBe(true);
    expect(boxB.needsReEncryption(boxB.encrypt(TOKEN))).toBe(false);
    expect(errorCode(() => createSecretBox({ key: keyB }).decrypt(payload))).toBe("unknown_key");
  });

  it("derives a deterministic key id", () => {
    expect(keyIdFor(key)).toBe(keyIdFor(Buffer.from(key)));
    expect(keyIdFor(key)).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("parseEncryptionKey", () => {
  it("accepts 32-byte base64 keys and rejects others", () => {
    expect(parseEncryptionKey(randomBytes(32).toString("base64"))).toHaveLength(32);
    expect(() => parseEncryptionKey(randomBytes(16).toString("base64"))).toThrow(
      "invalid encryption key",
    );
  });
});
