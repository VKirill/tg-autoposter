import { afterEach, describe, expect, it } from "vitest";

import { startWebhookServer, type WebhookServerApp } from "../src/apps/webhook-server.js";
import { UNREACHABLE_REDIS_URL, captureLogs, testConfig } from "./setup/services.js";

let app: WebhookServerApp | undefined;

afterEach(async () => {
  await app?.lifecycle.shutdown("test cleanup");
  app = undefined;
});

describe("health endpoints", () => {
  it("/healthz reports the version", async () => {
    app = await startWebhookServer(testConfig(), captureLogs());

    const response = await fetch(`${app.address}/healthz`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok", version: "integration-test" });
  });

  it("/readyz returns 200 when Postgres and Redis are up", async () => {
    app = await startWebhookServer(testConfig(), captureLogs());

    const response = await fetch(`${app.address}/readyz`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "ok",
      version: "integration-test",
      checks: { postgres: "ok", redis: "ok" },
    });
  });

  it("/readyz returns 503 when Redis is unreachable", async () => {
    app = await startWebhookServer(testConfig({ REDIS_URL: UNREACHABLE_REDIS_URL }), captureLogs());

    const response = await fetch(`${app.address}/readyz`);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      status: "unavailable",
      checks: { postgres: "ok", redis: "error" },
    });
  });

  it("unknown routes return a JSON 404 without details", async () => {
    app = await startWebhookServer(testConfig(), captureLogs());

    const response = await fetch(`${app.address}/webhook/1/secret`);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "not_found" });
  });
});
