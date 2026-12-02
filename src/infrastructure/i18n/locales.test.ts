import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createLogger } from "../logger/index.js";
import { LOCALES_DIR, SUPPORTED_LOCALES, createI18n } from "./i18n.js";

const silent = createLogger({ level: "silent", version: "test" });

async function ftlFiles(locale: string): Promise<string[]> {
  return (await readdir(join(LOCALES_DIR, locale))).filter((file) => file.endsWith(".ftl")).sort();
}

describe("locales/", () => {
  it("has the same .ftl files in every locale", async () => {
    const [first, ...rest] = await Promise.all(SUPPORTED_LOCALES.map(ftlFiles));
    for (const files of rest) expect(files).toEqual(first);
  });

  it("has the same message ids in every locale", async () => {
    const i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "ru", logger: silent });
    const [base, ...others] = SUPPORTED_LOCALES;
    const baseKeys = new Set(i18n.keys(base));
    for (const locale of others) {
      const keys = new Set(i18n.keys(locale));
      const onlyBase = [...baseKeys].filter((key) => !keys.has(key));
      const onlyOther = [...keys].filter((key) => !baseKeys.has(key));
      expect({ locale, [`only-${base}`]: onlyBase, [`only-${locale}`]: onlyOther }).toEqual({
        locale,
        [`only-${base}`]: [],
        [`only-${locale}`]: [],
      });
    }
  });
});
