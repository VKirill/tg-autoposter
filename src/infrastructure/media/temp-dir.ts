import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Logger } from "../logger/index.js";

export async function withTempDir<T>(
  mediaDir: string,
  prefix: string,
  fn: (dir: string) => Promise<T>,
  logger?: Logger,
): Promise<T> {
  const tmpRoot = join(mediaDir, "tmp");
  await mkdir(tmpRoot, { recursive: true });
  const dir = await mkdtemp(join(tmpRoot, `${prefix}-`));
  try {
    return await fn(dir);
  } finally {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch (error) {
      logger?.warn({ err: error }, "temp dir cleanup failed");
    }
  }
}

export async function sweepStaleTempDirs(
  mediaDir: string,
  olderThanMs: number,
  logger: Logger,
): Promise<number> {
  const tmpRoot = join(mediaDir, "tmp");
  let entries;
  try {
    entries = await readdir(tmpRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    logger.info({ removed: 0 }, "temp dirs swept");
    return 0;
  }

  const cutoff = Date.now() - olderThanMs;
  let removed = 0;
  for (const entry of entries) {
    const path = join(tmpRoot, entry.name);
    try {
      const info = await stat(path);
      if (info.mtimeMs >= cutoff) continue;
      await rm(path, { recursive: true, force: true });
      removed += 1;
    } catch (error) {
      logger.warn({ err: error }, "temp dir cleanup failed");
    }
  }
  logger.info({ removed }, "temp dirs swept");
  return removed;
}
