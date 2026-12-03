import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { ENV_KEYS } from "../src/infrastructure/config/index.js";

const root = new URL("../", import.meta.url);

async function read(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, root), "utf8");
}

describe("environment variable documentation", () => {
  it("exports the zod environment keys", () => {
    expect(ENV_KEYS).toContain("DATABASE_URL");
    expect(ENV_KEYS).toContain("WEBHOOK_UPDATE_PROCESSING");
    expect(new Set(ENV_KEYS).size).toBe(ENV_KEYS.length);
  });

  it("documents every key in the development env table", async () => {
    const development = await read("docs/development.md");
    const section = development.match(/## Environment Variables\n[\s\S]*?(?=\n## )/);
    expect(
      section,
      "docs/development.md must have an Environment Variables section",
    ).not.toBeNull();

    const table = section?.[0] ?? "";
    const missing = ENV_KEYS.filter((key) => !table.includes(`\`${key}\``));
    expect(missing, "add these keys to the docs/development.md env table").toEqual([]);
  });

  it("lists every key in .env.example", async () => {
    const example = await read(".env.example");
    const missing = ENV_KEYS.filter((key) => !new RegExp(`^#? ?${key}=`, "m").test(example));
    expect(missing, "add these keys to .env.example as KEY= or # KEY=").toEqual([]);
  });
});
