import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(root, "scripts/init-env.sh");
const token = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh";

interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runInitEnv(output: string, env: NodeJS.ProcessEnv): RunResult {
  const processEnv = { PATH: process.env.PATH ?? "", ...env };
  try {
    const stdout = execFileSync("bash", [script, "--non-interactive", "--output", output], {
      encoding: "utf8",
      env: processEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as {
      status?: number | null;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
    };
    return {
      status: typeof failure.status === "number" ? failure.status : -1,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? ""),
    };
  }
}

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    INIT_BOT_TOKEN: token,
    INIT_ADMIN_IDS: "111",
    INIT_DOMAIN: "example.com",
    ...overrides,
  };
}

function tempOutput(): string {
  return path.join(mkdtempSync(path.join(tmpdir(), "tgap-selfhost-")), ".env");
}

function parseEnvFile(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of content.split("\n")) {
    if (!/^[A-Z][A-Z0-9_]*=/.test(line)) continue;
    const separator = line.indexOf("=");
    values[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return values;
}

describe("self-host package", () => {
  it("generates a private .env without printing secrets", () => {
    const output = tempOutput();
    const result = runInitEnv(output, baseEnv());

    expect(result.status, result.stderr).toBe(0);
    expect(statSync(output).mode & 0o777).toBe(0o600);

    const values = parseEnvFile(readFileSync(output, "utf8"));
    expect(values).toMatchObject({
      BOT_TOKEN: token,
      ADMIN_TELEGRAM_IDS: "111",
      HOSTED_MODE: "false",
      UPDATES_MODE: "auto",
      TG_AUTOPOSTER_VERSION: "latest",
      DOMAIN: "example.com",
      PUBLIC_BASE_URL: "https://example.com",
      COMPOSE_PROFILES: "https",
    });
    expect(Buffer.from(values.ENCRYPTION_KEY ?? "", "base64")).toHaveLength(32);
    expect(values.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{48}$/);

    expect(result.stdout).not.toContain(token);
    expect(result.stdout).not.toContain(values.ENCRYPTION_KEY ?? "");
    expect(result.stdout).not.toContain(values.POSTGRES_PASSWORD ?? "");
  });

  it("refuses to overwrite without --force with exit code 2", () => {
    const output = tempOutput();
    expect(runInitEnv(output, baseEnv()).status).toBe(0);

    const second = runInitEnv(output, baseEnv());
    expect(second.status).toBe(2);
    expect(second.stderr).toContain(".env already exists; use --force to overwrite");
  });

  it("rejects an invalid bot token with exit code 3", () => {
    const result = runInitEnv(tempOutput(), baseEnv({ INIT_BOT_TOKEN: "bad" }));

    expect(result.status).toBe(3);
    expect(result.stderr).toContain("invalid bot token");
  });

  it("writes an empty PUBLIC_BASE_URL for polling mode", () => {
    const output = tempOutput();
    const result = runInitEnv(output, baseEnv({ INIT_DOMAIN: "" }));

    expect(result.status, result.stderr).toBe(0);
    const values = parseEnvFile(readFileSync(output, "utf8"));
    expect(values.PUBLIC_BASE_URL).toBe("");
    expect(values.DOMAIN).toBeUndefined();
    expect(values.COMPOSE_PROFILES).toBeUndefined();
  });

  it("ships the MIT license in LICENSE and package.json", () => {
    const license = readFileSync(path.join(root, "LICENSE"), "utf8");
    expect(license.startsWith("MIT License")).toBe(true);
    expect(license).toContain("Copyright (c) 2026 Kirill Vechkasov");

    const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      license?: string;
    };
    expect(packageJson.license).toBe("MIT");
  });
});
