import { Api, GrammyError, HttpError } from "grammy";
import { describe, expect, it } from "vitest";

import { createApiFactory } from "./api-factory.js";
import { describeTelegramError, isTokenRejected } from "./telegram-errors.js";
import { TEST_TOKEN, captureLogger } from "./test-helpers.test-support.js";

const factory = createApiFactory({
  apiRoot: "https://api.telegram.org",
  maxRetryAttempts: 0,
  maxDelaySeconds: 1,
});

/** An Api whose innermost transformer answers instead of the network. */
function apiAnswering(response: unknown) {
  const { logger, lines } = captureLogger();
  const api = new Api(TEST_TOKEN, factory.clientOptions());
  api.config.use(async () => response as never);
  factory.configure(api, logger);
  return { api, lines };
}

describe("createApiFactory", () => {
  it("logs successful calls with the method and without the payload", async () => {
    const { api, lines } = apiAnswering({ ok: true, result: true });
    await api.sendMessage(1, "very private text");
    const line = lines.find((entry) => entry.msg === "telegram api call");
    expect(line).toMatchObject({ level: "debug", method: "sendMessage", ok: true });
    expect(line).not.toHaveProperty("payload");
    expect(JSON.stringify(lines)).not.toContain("very private text");
  });

  it("logs API errors at WARN and throws GrammyError", async () => {
    const { api, lines } = apiAnswering({
      ok: false,
      error_code: 400,
      description: "Bad Request: x",
    });
    await expect(api.sendMessage(1, "hi")).rejects.toBeInstanceOf(GrammyError);
    expect(lines.find((entry) => entry.msg === "telegram api call failed")).toMatchObject({
      level: "warn",
      method: "sendMessage",
      errorCode: 400,
    });
  });
});

describe("describeTelegramError", () => {
  it("never includes the token-bearing URL of network errors", () => {
    const cause = new Error(`fetch failed https://api.telegram.org/bot${TEST_TOKEN}/sendMessage`);
    const summary = describeTelegramError(
      new HttpError("Network request for 'sendMessage' failed!", cause),
    );
    expect(summary).toMatchObject({ kind: "http", method: "sendMessage" });
    expect(JSON.stringify(summary)).not.toContain("api.telegram.org/bot");
    expect(JSON.stringify(summary)).not.toContain(TEST_TOKEN);
  });

  it("scrubs tokens from other errors", () => {
    const summary = describeTelegramError(new Error(`boom ${TEST_TOKEN}`));
    expect(JSON.stringify(summary)).not.toContain(TEST_TOKEN);
  });

  it("detects rejected tokens", () => {
    const error = new GrammyError(
      "Call to 'getMe' failed!",
      { ok: false, error_code: 401, description: "Unauthorized" },
      "getMe",
      {},
    );
    expect(isTokenRejected(error)).toBe(true);
    expect(isTokenRejected(new Error("x"))).toBe(false);
  });
});
