import { UnrecoverableError, type Job } from "bullmq";
import { describe, expect, it, vi } from "vitest";

import { createLogger } from "../logger/index.js";
import { BotUnavailableError } from "../telegram/errors.js";
import { withBotGuard } from "./bot-guard.js";

const logger = createLogger({ level: "silent", version: "test" });
const job = { id: "job-1", name: "publish", queueName: "publish" } as Job;

describe("withBotGuard", () => {
  it("turns BotUnavailableError into an unrecoverable bot_unavailable failure", async () => {
    const processor = vi.fn(async () => {
      throw new BotUnavailableError("bot-1");
    });
    await expect(withBotGuard(processor, logger)(job, "token")).rejects.toMatchObject({
      name: "UnrecoverableError",
      message: "bot_unavailable",
    });
    await expect(withBotGuard(processor, logger)(job, "token")).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it("passes other errors through unchanged", async () => {
    const failure = new Error("boom");
    const processor = vi.fn(async () => {
      throw failure;
    });
    await expect(withBotGuard(processor, logger)(job, "token")).rejects.toBe(failure);
  });

  it("returns the processor result", async () => {
    const processor = vi.fn(async () => ({ ok: true }));
    await expect(withBotGuard(processor, logger)(job, "token")).resolves.toEqual({ ok: true });
  });
});
