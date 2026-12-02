import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createLogger } from "../logger/index.js";
import { createI18n } from "./i18n.js";

function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(JSON.parse(chunk) as Record<string, unknown>);
    },
  };
  return { logger: createLogger({ level: "debug", version: "test", destination }), lines };
}

async function fixtureDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tgap-i18n-"));
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, text, "utf8");
  }
  return dir;
}

const FILES = {
  "ru/common.ftl": "common-hello = Привет, { $name }!\ncommon-only-ru = Только по-русски\n",
  "en/common.ftl": "common-hello = Hello, { $name }!\n",
};

describe("createI18n", () => {
  it("formats a key with a variable and no isolation marks", async () => {
    const { logger } = captureLogger();
    const i18n = await createI18n({
      localesDir: await fixtureDir(FILES),
      defaultLocale: "ru",
      logger,
    });
    const text = i18n.t("en", "common-hello", { name: "Kirill" });
    expect(text).toBe("Hello, Kirill!");
    expect(text).not.toMatch(/[⁨⁩]/);
    expect(i18n.t("ru", "common-hello", { name: "Кирилл" })).toBe("Привет, Кирилл!");
  });

  it("falls back to the default locale and warns once", async () => {
    const { logger, lines } = captureLogger();
    const i18n = await createI18n({
      localesDir: await fixtureDir(FILES),
      defaultLocale: "ru",
      logger,
    });
    expect(i18n.t("en", "common-only-ru")).toBe("Только по-русски");
    expect(i18n.t("en", "common-only-ru")).toBe("Только по-русски");
    const warnings = lines.filter((line) => line.msg === "i18n key missing in locale");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ key: "common-only-ru", locale: "en" });
  });

  it("returns the key for an unknown key", async () => {
    const { logger, lines } = captureLogger();
    const i18n = await createI18n({
      localesDir: await fixtureDir(FILES),
      defaultLocale: "ru",
      logger,
    });
    expect(i18n.t("ru", "common-nope")).toBe("common-nope");
    expect(lines.some((line) => line.msg === "i18n key missing")).toBe(true);
  });

  it("lists keys and reports presence", async () => {
    const { logger, lines } = captureLogger();
    const i18n = await createI18n({
      localesDir: await fixtureDir(FILES),
      defaultLocale: "ru",
      logger,
    });
    expect(i18n.keys("ru")).toEqual(["common-hello", "common-only-ru"]);
    expect(i18n.has("en", "common-only-ru")).toBe(false);
    expect(lines.find((line) => line.msg === "i18n loaded")).toMatchObject({
      keys: { ru: 2, en: 1 },
    });
  });

  it("rejects an invalid resource", async () => {
    const { logger } = captureLogger();
    const dir = await fixtureDir({ ...FILES, "en/common.ftl": "bad = {\n" });
    await expect(createI18n({ localesDir: dir, defaultLocale: "ru", logger })).rejects.toThrow(
      /i18n resource invalid: en\/common\.ftl/,
    );
  });

  it("negotiates Telegram language codes", async () => {
    const { logger } = captureLogger();
    const i18n = await createI18n({
      localesDir: await fixtureDir(FILES),
      defaultLocale: "ru",
      logger,
    });
    expect(i18n.negotiate(undefined)).toBe("ru");
    for (const code of ["ru", "ru-RU", "uk", "be", "kk"]) expect(i18n.negotiate(code)).toBe("ru");
    for (const code of ["en", "en-GB", "de", "pt-BR"]) expect(i18n.negotiate(code)).toBe("en");
  });
});
