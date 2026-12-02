import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { createLogger } from "../infrastructure/logger/index.js";
import { Lifecycle } from "./lifecycle.js";

function setup(timeoutMs = 1_000) {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: "debug",
    version: "test",
    destination: {
      write: (chunk: string) => lines.push(JSON.parse(chunk) as Record<string, unknown>),
    },
  });
  const exit = vi.fn<(code: number) => void>();
  const lifecycle = new Lifecycle({ logger, timeoutMs, exit });
  return { lifecycle, lines, exit };
}

const messages = (lines: Record<string, unknown>[]) => lines.map((line) => line.msg);

describe("Lifecycle", () => {
  it("runs close hooks in reverse registration order", async () => {
    const { lifecycle, exit } = setup();
    const order: string[] = [];
    for (const name of ["postgres", "redis", "http"]) {
      lifecycle.register(name, async () => {
        order.push(name);
      });
    }

    await expect(lifecycle.shutdown("SIGTERM")).resolves.toBe(0);
    expect(order).toEqual(["http", "redis", "postgres"]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("is idempotent", async () => {
    const { lifecycle, exit } = setup();
    const close = vi.fn(async () => {});
    lifecycle.register("db", close);

    const [first, second] = await Promise.all([
      lifecycle.shutdown("SIGTERM"),
      lifecycle.shutdown("SIGINT"),
    ]);
    expect(first).toBe(0);
    expect(second).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(() => lifecycle.register("late", async () => {})).toThrow(/during shutdown/);
  });

  it("respects the timeout, logs the stuck hook and still closes the rest", async () => {
    const { lifecycle, lines, exit } = setup(100);
    const closedAfterStuck = vi.fn(async () => {});
    lifecycle.register("postgres", closedAfterStuck);
    lifecycle.register("stuck", () => new Promise<void>(() => {}));

    const started = performance.now();
    await expect(lifecycle.shutdown("SIGTERM")).resolves.toBe(1);
    expect(performance.now() - started).toBeLessThan(1_000);

    expect(closedAfterStuck).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(lines.find((line) => line.msg === "close hook timed out")).toMatchObject({
      level: "error",
      hook: "stuck",
    });
  });

  it("reports failing hooks with exit code 1", async () => {
    const { lifecycle, lines } = setup();
    lifecycle.register("broken", async () => {
      throw new Error("close failed");
    });

    await expect(lifecycle.shutdown("SIGTERM")).resolves.toBe(1);
    expect(lines.find((line) => line.msg === "close hook failed")).toMatchObject({
      level: "error",
      hook: "broken",
    });
  });

  it("logs shutdown start and completion with the signal and duration", async () => {
    const { lifecycle, lines } = setup();
    await lifecycle.shutdown("SIGINT");
    expect(messages(lines)).toEqual(
      expect.arrayContaining(["shutdown started", "shutdown complete"]),
    );
    expect(lines.find((line) => line.msg === "shutdown complete")).toMatchObject({
      signal: "SIGINT",
      exitCode: 0,
      durationMs: expect.any(Number),
    });
  });

  it("shuts down on signals and on fatal process errors", async () => {
    const signals = setup();
    const target = new EventEmitter();
    const uninstall = signals.lifecycle.installProcessHandlers(target);
    target.emit("SIGTERM", "SIGTERM");
    await vi.waitFor(() => expect(signals.exit).toHaveBeenCalledWith(0));
    uninstall();
    expect(target.listenerCount("SIGTERM")).toBe(0);

    const fatal = setup();
    const fatalTarget = new EventEmitter();
    fatal.lifecycle.installProcessHandlers(fatalTarget);
    fatalTarget.emit("unhandledRejection", new Error("lost promise"));
    await vi.waitFor(() => expect(fatal.exit).toHaveBeenCalledWith(1));
    expect(fatal.lines.find((line) => line.msg === "fatal process error")).toMatchObject({
      level: "fatal",
      kind: "unhandledRejection",
    });
  });
});
