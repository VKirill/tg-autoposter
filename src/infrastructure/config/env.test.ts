import { describe, expect, it } from "vitest";

import { ConfigError, describeConfig, parseConfig } from "./env.js";

const SECRET = "Sup3rS3cretPassw0rd";

const validEnv = {
  NODE_ENV: "production",
  DATABASE_URL: `postgres://app:${SECRET}@db.internal:5432/tg_autoposter`,
  REDIS_URL: `redis://:${SECRET}@redis.internal:6379/0`,
} satisfies NodeJS.ProcessEnv;

function captureError(source: NodeJS.ProcessEnv): ConfigError {
  try {
    parseConfig(source);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected parseConfig to throw");
}

describe("parseConfig", () => {
  it("accepts a valid environment and applies defaults", () => {
    const config = parseConfig(validEnv);

    expect(config).toMatchObject({
      nodeEnv: "production",
      logLevel: "info",
      httpHost: "0.0.0.0",
      httpPort: 3000,
      appVersion: "dev",
      shutdownTimeoutMs: 10_000,
      publicBaseUrl: undefined,
    });
    expect(config.unsetOptionalKeys).toEqual(["PUBLIC_BASE_URL"]);
  });

  it("returns a frozen object", () => {
    const config = parseConfig(validEnv);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.unsetOptionalKeys)).toBe(true);
  });

  it("defaults LOG_LEVEL to debug in development and info elsewhere", () => {
    expect(parseConfig({ ...validEnv, NODE_ENV: "development" }).logLevel).toBe("debug");
    expect(parseConfig({ ...validEnv, NODE_ENV: "test" }).logLevel).toBe("info");
    expect(parseConfig({ ...validEnv, LOG_LEVEL: "warn" }).logLevel).toBe("warn");
  });

  it("coerces numbers and keeps explicit values", () => {
    const config = parseConfig({
      ...validEnv,
      HTTP_PORT: "8080",
      SHUTDOWN_TIMEOUT_MS: "2500",
      APP_VERSION: "abc123",
      PUBLIC_BASE_URL: "https://tg.example.com",
    });
    expect(config.httpPort).toBe(8080);
    expect(config.shutdownTimeoutMs).toBe(2500);
    expect(config.appVersion).toBe("abc123");
    expect(config.publicBaseUrl).toBe("https://tg.example.com");
    expect(config.unsetOptionalKeys).toEqual([]);
  });

  it("treats empty strings as unset", () => {
    const config = parseConfig({ ...validEnv, LOG_LEVEL: "", HTTP_PORT: "", PUBLIC_BASE_URL: "" });
    expect(config.logLevel).toBe("info");
    expect(config.httpPort).toBe(3000);
    expect(config.publicBaseUrl).toBeUndefined();
  });

  it("reports missing required keys", () => {
    const error = captureError({});
    expect(error.issues).toEqual(
      expect.arrayContaining([
        { key: "DATABASE_URL", reason: "is required" },
        { key: "REDIS_URL", reason: "is required" },
      ]),
    );
  });

  it("lists every invalid key without leaking values", () => {
    const error = captureError({
      NODE_ENV: "staging",
      LOG_LEVEL: SECRET,
      DATABASE_URL: `mysql://app:${SECRET}@db/x`,
      REDIS_URL: `http://${SECRET}@redis`,
      HTTP_PORT: `${SECRET}`,
      SHUTDOWN_TIMEOUT_MS: "5",
    });

    const keys = error.issues.map((issue) => issue.key).sort();
    expect(keys).toEqual(
      [
        "DATABASE_URL",
        "HTTP_PORT",
        "LOG_LEVEL",
        "NODE_ENV",
        "REDIS_URL",
        "SHUTDOWN_TIMEOUT_MS",
      ].sort(),
    );
    expect(error.message).not.toContain(SECRET);
    expect(JSON.stringify(error.issues)).not.toContain(SECRET);
  });
});

describe("describeConfig", () => {
  it("contains only non-secret keys", () => {
    const summary = describeConfig(parseConfig(validEnv));
    expect(summary).toEqual({ env: "production", port: 3000, version: "dev", logLevel: "info" });
    expect(JSON.stringify(summary)).not.toContain(SECRET);
  });
});
