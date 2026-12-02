import { describe, expect, it } from "vitest";

import { startWebhookServer } from "../src/apps/webhook-server.js";
import { startWorker } from "../src/apps/worker.js";
import type { ManagedWorker } from "../src/infrastructure/queue/index.js";
import { captureLogs, testConfig } from "./setup/services.js";

/** Network handles (sockets, servers) currently keeping the event loop alive. */
function networkHandles(): number {
  return process
    .getActiveResourcesInfo()
    .filter((resource) => resource.startsWith("TCP") || resource.startsWith("Pipe")).length;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("graceful shutdown", () => {
  it("closes HTTP, worker, Redis and Postgres without leaving open handles", async () => {
    await settle();
    const baseline = networkHandles();
    const logger = captureLogs();

    const web = await startWebhookServer(testConfig(), logger);
    const worker = await startWorker(testConfig(), logger);

    // Touch every dependency so all connections are really open.
    const ready = await fetch(`${web.address}/readyz`);
    expect(ready.status).toBe(200);
    expect(networkHandles()).toBeGreaterThan(baseline);

    await expect(worker.lifecycle.shutdown("SIGTERM")).resolves.toBe(0);
    await expect(web.lifecycle.shutdown("SIGTERM")).resolves.toBe(0);

    expect(web.server.server.listening).toBe(false);
    await expect(fetch(`${web.address}/healthz`)).rejects.toThrow();
    const managed = worker.workers as readonly ManagedWorker[];
    expect(managed.every((handle) => handle.worker.closing !== undefined)).toBe(true);

    await settle();
    expect(networkHandles()).toBeLessThanOrEqual(baseline);
  });
});
