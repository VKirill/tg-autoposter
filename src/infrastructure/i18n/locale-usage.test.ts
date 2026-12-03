import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { Message, parse } from "@fluent/syntax";
import { describe, expect, it } from "vitest";

import { LOCALES_DIR, SUPPORTED_LOCALES, type Locale } from "./i18n.js";

const SOURCE_ROOT = new URL("../../", import.meta.url);

const KEY_PATTERNS = [
  /\bt\(\s*(?:[^,()]+,\s*)?["'`]([a-z][a-z0-9_-]*)["'`]/g,
  /\b(?:labelKey|messageKey|textKey)\s*:\s*["']([a-z][a-z0-9_-]*)["']/g,
  /new DomainError\(\s*["'][^"']+["']\s*,\s*["']([a-z][a-z0-9_-]*)["']/g,
] as const;

/** Locale keys used with literal strings in one TypeScript source file. */
export function collectKeys(source: string): readonly string[] {
  const keys = new Set<string>();
  for (const pattern of KEY_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(path)));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      files.push(path);
    }
  }
  return files.sort();
}

async function messageKeys(locale: Locale): Promise<ReadonlySet<string>> {
  const keys = new Set<string>();
  const dir = join(LOCALES_DIR, locale);
  const files = (await readdir(dir)).filter((file) => file.endsWith(".ftl")).sort();
  for (const file of files) {
    const resource = parse(await readFile(join(dir, file), "utf8"), { withSpans: false });
    for (const entry of resource.body) {
      if (entry instanceof Message) keys.add(entry.id.name);
    }
  }
  return keys;
}

describe("locale key usage", () => {
  it("collects keys from translation calls, key properties and DomainError", () => {
    expect(
      collectKeys(
        [
          `ctx.t("one-key")`,
          `i18n.t(locale, 'two-key')`,
          `const x = { labelKey: "three-key", messageKey: 'four-key', textKey: "five-key" }`,
          `new DomainError("some_code", "six-key")`,
          `ctx.t(\`seven-key\`)`,
        ].join("\n"),
      ),
    ).toEqual(["five-key", "four-key", "one-key", "seven-key", "six-key", "three-key", "two-key"]);
    expect(collectKeys(`ctx.t("no-such-key")`)).toEqual(["no-such-key"]);
  });

  it("every literal key used by src exists in ru and en", async () => {
    const root = SOURCE_ROOT.pathname;
    const used = new Set<string>();
    for (const file of await sourceFiles(root)) {
      for (const key of collectKeys(await readFile(file, "utf8"))) used.add(key);
    }
    const byLocale = new Map<Locale, ReadonlySet<string>>();
    for (const locale of SUPPORTED_LOCALES) byLocale.set(locale, await messageKeys(locale));

    const missing = Object.fromEntries(
      SUPPORTED_LOCALES.map((locale) => {
        const known = byLocale.get(locale) ?? new Set<string>();
        return [locale, [...used].filter((key) => !known.has(key)).sort()];
      }),
    );
    expect(missing).toEqual({ ru: [], en: [] });
  });
});
