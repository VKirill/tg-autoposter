import type { Job } from "bullmq";
import { describe, expect, it, vi } from "vitest";

import { createLogger } from "../logger/index.js";
import { createDispatchingProcessor, type JobRegistration } from "./job-registry.js";

const logger = createLogger({ level: "silent", version: "test" });

function fakeJob(name: string): Job {
  return { name } as Job;
}

describe("createDispatchingProcessor", () => {
  it("dispatches by job name and passes the token", async () => {
    const publish = vi.fn(async () => "published");
    const other = vi.fn(async () => "other");
    const registrations: JobRegistration[] = [
      { queue: "publish", name: "publish", handle: publish },
      { queue: "publish", name: "retry", handle: other },
      { queue: "stats", name: "publish", handle: other },
    ];
    const processor = createDispatchingProcessor("publish", registrations, logger);
    await expect(processor(fakeJob("publish"), "token-1")).resolves.toBe("published");
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ name: "publish" }), "token-1");
    expect(other).not.toHaveBeenCalled();
  });

  it("throws on duplicate names for one queue", () => {
    const handle = async () => undefined;
    expect(() =>
      createDispatchingProcessor(
        "publish",
        [
          { queue: "publish", name: "publish", handle },
          { queue: "publish", name: "publish", handle },
        ],
        logger,
      ),
    ).toThrow("duplicate job handler publish/publish");
  });

  it("rejects unknown job names", async () => {
    const processor = createDispatchingProcessor("publish", [], logger);
    await expect(processor(fakeJob("nope"), undefined)).rejects.toThrow("unknown job publish/nope");
  });
});
