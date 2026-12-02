import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describeConfig, loadConfig, type AppConfig } from "../infrastructure/config/index.js";
import { createLogger, type Logger } from "../infrastructure/logger/index.js";

export type ProcessRole = "webhook-server" | "worker" | "migrate";

export interface ProcessContext {
  readonly config: AppConfig;
  readonly logger: Logger;
}

export function createProcessLogger(config: AppConfig, role: ProcessRole): Logger {
  return createLogger({
    level: config.logLevel,
    version: config.appVersion,
    pretty: config.nodeEnv === "development",
  }).child({ role });
}

/**
 * Loads config and creates the process logger. Config errors happen before a
 * logger exists, so they go to stderr; the message lists keys, never values.
 */
export function bootstrapProcess(role: ProcessRole): ProcessContext {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    process.stderr.write(
      `${role} failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }

  const logger = createProcessLogger(config, role);
  logger.info(
    { role, version: config.appVersion, nodeVersion: process.version },
    "process starting",
  );
  logger.info(describeConfig(config), "config loaded");
  if (config.unsetOptionalKeys.length > 0) {
    logger.debug({ unset: config.unsetOptionalKeys }, "optional config keys not set");
  }
  return { config, logger };
}

/** True when the module at `moduleUrl` is the script Node was started with. */
export function isMainModule(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
