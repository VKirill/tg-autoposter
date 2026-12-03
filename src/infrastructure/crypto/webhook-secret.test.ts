import { describe, expect, it } from "vitest";

import { generateWebhookSecret, hashWebhookSecret, verifyWebhookSecret } from "./webhook-secret.js";

describe("webhook secrets", () => {
  it("generates 43-char base64url secrets", () => {
    const secret = generateWebhookSecret();
    expect(secret).toHaveLength(43);
    expect(secret).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(generateWebhookSecret()).not.toBe(secret);
  });

  it("hashes to 64 hex chars", () => {
    expect(hashWebhookSecret(generateWebhookSecret())).toMatch(/^[0-9a-f]{64}$/);
  });

  it("verifies only the matching secret", () => {
    const secret = generateWebhookSecret();
    const hash = hashWebhookSecret(secret);
    expect(verifyWebhookSecret(secret, hash)).toBe(true);
    expect(verifyWebhookSecret(generateWebhookSecret(), hash)).toBe(false);
    expect(verifyWebhookSecret(secret, "abc")).toBe(false);
    expect(verifyWebhookSecret("", hash)).toBe(false);
  });
});
