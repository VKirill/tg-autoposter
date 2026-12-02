import { mkdir, mkdtemp, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createLogger } from "../logger/index.js";
import { sweepStaleTempDirs, withTempDir } from "./temp-dir.js";

const logger = createLogger({ level: "silent", version: "test" });
const HOUR_MS = 60 * 60 * 1000;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("withTempDir", () => {
  it("removes the directory after success", async () => {
    const mediaDir = await mkdtemp(join(tmpdir(), "tgap-temp-root-"));
    let created = "";

    const result = await withTempDir(
      mediaDir,
      "success",
      async (dir) => {
        created = dir;
        expect(await exists(dir)).toBe(true);
        return 42;
      },
      logger,
    );

    expect(result).toBe(42);
    expect(await exists(created)).toBe(false);
  });

  it("removes the directory after a throw", async () => {
    const mediaDir = await mkdtemp(join(tmpdir(), "tgap-temp-root-"));
    let created = "";

    const error = await withTempDir(
      mediaDir,
      "failure",
      async (dir) => {
        created = dir;
        throw new Error("job failed");
      },
      logger,
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect(await exists(created)).toBe(false);
  });
});

describe("sweepStaleTempDirs", () => {
  it("removes only entries older than the cutoff", async () => {
    const mediaDir = await mkdtemp(join(tmpdir(), "tgap-temp-root-"));
    const tmp = join(mediaDir, "tmp");
    const oldDir = join(tmp, "old-job");
    const newDir = join(tmp, "new-job");
    await mkdir(oldDir, { recursive: true });
    await mkdir(newDir, { recursive: true });
    const oldTime = new Date(Date.now() - 7 * HOUR_MS);
    await utimes(oldDir, oldTime, oldTime);

    const removed = await sweepStaleTempDirs(mediaDir, 6 * HOUR_MS, logger);

    expect(removed).toBe(1);
    expect(await exists(oldDir)).toBe(false);
    expect(await exists(newDir)).toBe(true);
  });

  it("returns zero when the temp root does not exist", async () => {
    const mediaDir = await mkdtemp(join(tmpdir(), "tgap-temp-root-"));

    await expect(sweepStaleTempDirs(mediaDir, HOUR_MS, logger)).resolves.toBe(0);
  });
});
