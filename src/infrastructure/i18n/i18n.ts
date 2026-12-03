import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { FluentBundle, FluentResource, type FluentVariable } from "@fluent/bundle";
import { negotiateLanguages } from "@fluent/langneg";
import { Junk, parse } from "@fluent/syntax";

import type { Logger } from "../logger/index.js";

export const SUPPORTED_LOCALES = ["ru", "en"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

/** `locales/` at the repository root (also copied into the Docker image). */
export const LOCALES_DIR = fileURLToPath(new URL("../../../locales", import.meta.url));

/** Languages served in Russian; everything else negotiates against `SUPPORTED_LOCALES`. */
const RUSSIAN_SPEAKING = new Set(["ru", "uk", "be", "kk"]);

export type I18nParams = Readonly<Record<string, string | number | Date>>;

export interface I18n {
  readonly locales: readonly Locale[];
  readonly defaultLocale: Locale;
  /** Formats `key`; falls back to the default locale, then to the key itself. */
  t(locale: Locale, key: string, params?: I18nParams): string;
  has(locale: Locale, key: string): boolean;
  /** Maps a Telegram `language_code` to a supported locale. */
  negotiate(languageCode: string | undefined): Locale;
  /** Sorted message ids of a locale. */
  keys(locale: Locale): readonly string[];
}

export interface CreateI18nOptions {
  readonly localesDir: string;
  readonly defaultLocale: Locale;
  readonly logger: Logger;
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

interface LoadedLocale {
  readonly bundle: FluentBundle;
  readonly keys: readonly string[];
}

async function loadLocale(localesDir: string, locale: Locale): Promise<LoadedLocale> {
  const dir = join(localesDir, locale);
  const files = (await readdir(dir)).filter((file) => file.endsWith(".ftl")).sort();
  // No Unicode isolation marks: Telegram shows them as stray characters.
  const bundle = new FluentBundle(locale, { useIsolating: false });
  const keys = new Set<string>();

  for (const file of files) {
    const text = await readFile(join(dir, file), "utf8");
    // The runtime parser skips broken entries silently; the full parser reports them as Junk.
    const junk = parse(text, { withSpans: false }).body.filter((entry) => entry instanceof Junk);
    const resource = new FluentResource(text);
    const errors = [...junk, ...bundle.addResource(resource)];
    if (errors.length > 0) {
      throw new Error(`i18n resource invalid: ${locale}/${file}: ${errors.length} error(s)`);
    }
    for (const entry of resource.body) {
      // Terms are stored with a leading "-" and are not addressable messages.
      if (!entry.id.startsWith("-")) keys.add(entry.id);
    }
  }
  return { bundle, keys: Object.freeze([...keys].sort()) };
}

/**
 * Loads every `locales/<locale>/*.ftl` file. Rejects when a file has syntax
 * errors or overrides an existing message.
 */
export async function createI18n(options: CreateI18nOptions): Promise<I18n> {
  const logger = options.logger.child({ component: "i18n" });
  const loaded = new Map<Locale, LoadedLocale>();
  for (const locale of SUPPORTED_LOCALES) {
    loaded.set(locale, await loadLocale(options.localesDir, locale));
  }

  const warned = new Set<string>();
  function warnOnce(id: string, fields: Record<string, unknown>, message: string): void {
    if (warned.has(id)) return;
    warned.add(id);
    logger.warn(fields, message);
  }

  function bundleFor(locale: Locale): FluentBundle {
    const entry = loaded.get(locale) ?? loaded.get(options.defaultLocale);
    if (!entry) throw new Error(`i18n locale not loaded: ${locale}`);
    return entry.bundle;
  }

  const keyCounts = Object.fromEntries(
    [...loaded].map(([locale, entry]) => [locale, entry.keys.length]),
  );
  logger.info({ locales: [...SUPPORTED_LOCALES], keys: keyCounts }, "i18n loaded");

  return {
    locales: SUPPORTED_LOCALES,
    defaultLocale: options.defaultLocale,

    t(locale, key, params) {
      let bundle = bundleFor(locale);
      let message = bundle.getMessage(key);
      let usedLocale = locale;
      if (!message && locale !== options.defaultLocale) {
        bundle = bundleFor(options.defaultLocale);
        message = bundle.getMessage(key);
        usedLocale = options.defaultLocale;
        if (message) {
          warnOnce(`${locale}:${key}`, { key, locale }, "i18n key missing in locale");
        }
      }
      if (!message) {
        warnOnce(`missing:${key}`, { key }, "i18n key missing");
        return key;
      }
      if (!message.value) {
        warnOnce(`novalue:${key}`, { key, locale: usedLocale }, "i18n key has no value");
        return key;
      }
      const errors: Error[] = [];
      // Params are never logged: they may contain names or post titles.
      const text = bundle.formatPattern(
        message.value,
        params as Record<string, FluentVariable> | undefined,
        errors,
      );
      if (errors.length > 0) {
        warnOnce(
          `format:${usedLocale}:${key}`,
          { key, locale: usedLocale, errorCount: errors.length },
          "i18n format error",
        );
      }
      return text;
    },

    has(locale, key) {
      return loaded.get(locale)?.bundle.hasMessage(key) ?? false;
    },

    negotiate(languageCode) {
      if (!languageCode || languageCode.trim() === "") return options.defaultLocale;
      const base = languageCode.toLowerCase().split("-")[0] ?? "";
      if (RUSSIAN_SPEAKING.has(base)) return "ru";
      const [match] = negotiateLanguages([languageCode], [...SUPPORTED_LOCALES], {
        strategy: "lookup",
        defaultLocale: "en",
      });
      return isLocale(match) ? match : "en";
    },

    keys(locale) {
      return loaded.get(locale)?.keys ?? [];
    },
  };
}
