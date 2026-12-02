import { describe, expect, it } from "vitest";

import { HOUR_MS } from "../../../shared/index.js";
import { evaluateWebhookHealth, type WebhookHealthInput } from "./webhook-health.js";

const NOW = new Date("2026-12-02T12:00:00Z");
const PREFIX = "https://tg.test/webhook/bot-1/";
const ERROR = "Wrong response from the webhook: 502 Bad Gateway";

function input(overrides: Partial<WebhookHealthInput> = {}): WebhookHealthInput {
  return {
    status: "active",
    storedError: null,
    storedErrorAt: null,
    info: { url: `${PREFIX}secret` },
    expectedUrlPrefix: PREFIX,
    now: NOW,
    ...overrides,
  };
}

function seconds(msAgo: number): number {
  return Math.floor((NOW.getTime() - msAgo) / 1000);
}

const currentError = {
  url: `${PREFIX}secret`,
  lastErrorMessage: ERROR,
  lastErrorDate: seconds(10_000),
};

describe("evaluateWebhookHealth", () => {
  it("ok without errors", () => {
    expect(evaluateWebhookHealth(input())).toEqual({ action: "ok" });
  });

  it("records a new current error", () => {
    expect(evaluateWebhookHealth(input({ info: currentError }))).toEqual({
      action: "record",
      error: ERROR,
    });
  });

  it("escalates the same error after more than 24 hours", () => {
    const storedErrorAt = new Date(NOW.getTime() - 24 * HOUR_MS - 1);
    expect(
      evaluateWebhookHealth(input({ info: currentError, storedError: ERROR, storedErrorAt })),
    ).toEqual({ action: "escalate", error: ERROR });
  });

  it("does not escalate at 23 hours", () => {
    const storedErrorAt = new Date(NOW.getTime() - 23 * HOUR_MS);
    expect(
      evaluateWebhookHealth(input({ info: currentError, storedError: ERROR, storedErrorAt })),
    ).toEqual({ action: "ok" });
  });

  it("does not escalate a bot already in error twice", () => {
    const storedErrorAt = new Date(NOW.getTime() - 48 * HOUR_MS);
    expect(
      evaluateWebhookHealth(
        input({ status: "error", info: currentError, storedError: ERROR, storedErrorAt }),
      ),
    ).toEqual({ action: "ok" });
  });

  it("clears an error that Telegram no longer reports", () => {
    expect(
      evaluateWebhookHealth(input({ status: "error", storedError: ERROR, storedErrorAt: NOW })),
    ).toEqual({ action: "clear" });
  });

  it("treats a 3-hour-old error as no error", () => {
    const stale = { ...currentError, lastErrorDate: seconds(3 * HOUR_MS) };
    expect(evaluateWebhookHealth(input({ info: stale }))).toEqual({ action: "ok" });
  });

  it("keeps errors set by our own checks", () => {
    expect(
      evaluateWebhookHealth(input({ status: "error", storedError: "webhook_url_changed" })),
    ).toEqual({ action: "ok" });
  });

  it("detects a webhook pointing somewhere else", () => {
    expect(evaluateWebhookHealth(input({ info: { url: "https://other.example/hook" } }))).toEqual({
      action: "url_mismatch",
    });
  });
});
