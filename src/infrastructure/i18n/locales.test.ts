import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  Junk,
  Message,
  Term,
  parse,
  type CallArguments,
  type Expression,
  type Pattern,
} from "@fluent/syntax";
import { describe, expect, it } from "vitest";

import { LOCALES_DIR, SUPPORTED_LOCALES, type Locale } from "./i18n.js";

interface ParsedEntry {
  readonly kind: "message" | "term";
  readonly id: string;
  readonly file: string;
  readonly value: Pattern | null;
  readonly attributes: ReadonlyMap<string, Pattern>;
}

interface ParsedLocaleFile {
  readonly locale: Locale;
  readonly file: string;
  readonly entries: readonly ParsedEntry[];
}

function visitCallArguments(args: CallArguments, visit: (expression: Expression) => void): void {
  for (const expression of args.positional) visitExpression(expression, visit);
}

function visitExpression(expression: Expression, visit: (expression: Expression) => void): void {
  visit(expression);
  switch (expression.type) {
    case "SelectExpression":
      visitExpression(expression.selector, visit);
      for (const variant of expression.variants) visitPattern(variant.value, visit);
      return;
    case "FunctionReference":
      visitCallArguments(expression.arguments, visit);
      return;
    case "TermReference":
      if (expression.arguments) visitCallArguments(expression.arguments, visit);
      return;
    case "Placeable":
      visitExpression(expression.expression, visit);
      return;
    default:
      return;
  }
}

function visitPattern(pattern: Pattern, visit: (expression: Expression) => void): void {
  for (const element of pattern.elements) {
    if (element.type === "Placeable") visitExpression(element.expression, visit);
  }
}

function patternVariables(pattern: Pattern | null): ReadonlySet<string> {
  const variables = new Set<string>();
  if (!pattern) return variables;
  visitPattern(pattern, (expression) => {
    if (expression.type === "VariableReference") variables.add(expression.id.name);
  });
  return variables;
}

function checkSelectDefaults(pattern: Pattern | null, where: string, errors: string[]): void {
  if (!pattern) return;
  visitPattern(pattern, (expression) => {
    if (
      expression.type === "SelectExpression" &&
      !expression.variants.some((variant) => variant.default)
    ) {
      errors.push(`${where}: select expression has no default variant`);
    }
  });
}

function sorted(values: ReadonlySet<string> | readonly string[]): string[] {
  return [...values].sort();
}

function difference(left: readonly string[], right: readonly string[]): string[] {
  const other = new Set(right);
  return left.filter((value) => !other.has(value));
}

function summarizeEntry(entry: Message | Term, file: string, errors: string[]): ParsedEntry {
  const kind = entry instanceof Message ? "message" : "term";
  const id = entry.id.name;
  const where = `${file}:${id}`;
  checkSelectDefaults(entry.value, where, errors);
  const attributes = new Map<string, Pattern>();
  for (const attribute of entry.attributes) {
    attributes.set(attribute.id.name, attribute.value);
    checkSelectDefaults(attribute.value, `${where}.${attribute.id.name}`, errors);
  }
  return { kind, id, file, value: entry.value, attributes };
}

async function readLocaleFile(
  localesDir: string,
  locale: Locale,
  file: string,
  errors: string[],
): Promise<ParsedLocaleFile> {
  const source = await readFile(join(localesDir, locale, file), "utf8");
  const resource = parse(source, { withSpans: false });
  const entries: ParsedEntry[] = [];
  for (const entry of resource.body) {
    if (entry instanceof Junk) {
      const preview = entry.content.replace(/\s+/g, " ").trim().slice(0, 80);
      errors.push(`${locale}/${file}: junk: ${preview}`);
    } else if (entry instanceof Message || entry instanceof Term) {
      entries.push(summarizeEntry(entry, `${locale}/${file}`, errors));
    }
  }
  return { locale, file, entries };
}

async function readLocale(
  localesDir: string,
  locale: Locale,
  errors: string[],
): Promise<{ files: string[]; entriesByFile: Map<string, readonly ParsedEntry[]> }> {
  const files = (await readdir(join(localesDir, locale)))
    .filter((file) => file.endsWith(".ftl"))
    .sort();
  const entriesByFile = new Map<string, readonly ParsedEntry[]>();
  for (const file of files) {
    const parsed = await readLocaleFile(localesDir, locale, file, errors);
    entriesByFile.set(file, parsed.entries);
  }
  return { files, entriesByFile };
}

function compareVariables(
  where: string,
  base: Pattern | null,
  other: Pattern | null,
  errors: string[],
): void {
  const baseVariables = sorted(patternVariables(base));
  const otherVariables = sorted(patternVariables(other));
  if (baseVariables.join("\n") === otherVariables.join("\n")) return;
  errors.push(
    `${where}: variables differ (ru-only: ${difference(baseVariables, otherVariables).join(", ") || "none"}; en-only: ${difference(otherVariables, baseVariables).join(", ") || "none"})`,
  );
}

function compareEntryPair(
  file: string,
  base: ParsedEntry,
  other: ParsedEntry,
  errors: string[],
): void {
  const where = `${file}:${base.id}`;
  if (base.kind !== other.kind) {
    errors.push(`${where}: entry kind differs (${base.kind} vs ${other.kind})`);
  }
  const baseAttributes = sorted([...base.attributes.keys()]);
  const otherAttributes = sorted([...other.attributes.keys()]);
  if (baseAttributes.join("\n") !== otherAttributes.join("\n")) {
    errors.push(
      `${where}: attributes differ (ru-only: ${difference(baseAttributes, otherAttributes).join(", ") || "none"}; en-only: ${difference(otherAttributes, baseAttributes).join(", ") || "none"})`,
    );
  }
  compareVariables(where, base.value, other.value, errors);
  for (const name of baseAttributes) {
    const baseAttribute = base.attributes.get(name);
    const otherAttribute = other.attributes.get(name);
    if (baseAttribute && otherAttribute) {
      compareVariables(`${where}.${name}`, baseAttribute, otherAttribute, errors);
    }
  }
}

function compareFileEntries(
  file: string,
  baseEntries: readonly ParsedEntry[],
  otherEntries: readonly ParsedEntry[],
  errors: string[],
): void {
  const baseById = new Map(baseEntries.map((entry) => [`${entry.kind}:${entry.id}`, entry]));
  const otherById = new Map(otherEntries.map((entry) => [`${entry.kind}:${entry.id}`, entry]));
  const baseIds = sorted([...baseById.keys()]);
  const otherIds = sorted([...otherById.keys()]);
  const onlyBase = difference(baseIds, otherIds);
  const onlyOther = difference(otherIds, baseIds);
  if (onlyBase.length > 0 || onlyOther.length > 0) {
    errors.push(
      `${file}: entry ids differ (ru-only: ${onlyBase.join(", ") || "none"}; en-only: ${onlyOther.join(", ") || "none"})`,
    );
  }
  for (const id of baseIds) {
    const base = baseById.get(id);
    const other = otherById.get(id);
    if (base && other) compareEntryPair(file, base, other, errors);
  }
}

function checkDuplicateIds(
  locale: Locale,
  entriesByFile: ReadonlyMap<string, readonly ParsedEntry[]>,
  errors: string[],
): void {
  const seen = new Map<string, string>();
  for (const [file, entries] of entriesByFile) {
    for (const entry of entries) {
      const first = seen.get(entry.id);
      if (first) {
        errors.push(`${locale}: duplicate message id ${entry.id} in ${first} and ${file}`);
      } else {
        seen.set(entry.id, file);
      }
    }
  }
}

/** Structural parity checks of a locale tree; returns human-readable failures. */
export async function analyzeLocales(
  localesDir: string,
  locales: readonly Locale[] = SUPPORTED_LOCALES,
): Promise<string[]> {
  const errors: string[] = [];
  const trees = new Map<Locale, Awaited<ReturnType<typeof readLocale>>>();
  for (const locale of locales) trees.set(locale, await readLocale(localesDir, locale, errors));

  const [baseLocale, ...otherLocales] = locales;
  const base = baseLocale ? trees.get(baseLocale) : undefined;
  if (!baseLocale || !base) return errors;

  for (const locale of otherLocales) {
    const tree = trees.get(locale);
    if (!tree) continue;
    if (tree.files.join("\n") !== base.files.join("\n")) {
      errors.push(
        `locale files differ (${baseLocale}-only: ${difference(base.files, tree.files).join(", ") || "none"}; ${locale}-only: ${difference(tree.files, base.files).join(", ") || "none"})`,
      );
    }
  }

  for (const [locale, tree] of trees) checkDuplicateIds(locale, tree.entriesByFile, errors);

  for (const locale of otherLocales) {
    const tree = trees.get(locale);
    if (!tree) continue;
    for (const file of base.files) {
      const baseEntries = base.entriesByFile.get(file);
      const otherEntries = tree.entriesByFile.get(file);
      if (baseEntries && otherEntries) compareFileEntries(file, baseEntries, otherEntries, errors);
    }
  }
  return errors;
}

const fixtures = fileURLToPath(new URL("../../../test/fixtures/locales", import.meta.url));

describe("locales/", () => {
  it("has complete parity and valid Fluent syntax in the real tree", async () => {
    await expect(analyzeLocales(LOCALES_DIR)).resolves.toEqual([]);
  });

  it("fails when variables differ between locales", async () => {
    const errors = await analyzeLocales(join(fixtures, "variable-mismatch"));
    expect(errors.some((error) => error.includes("variables differ"))).toBe(true);
    expect(errors.join("\n")).toContain("ru-only: n");
    expect(errors.join("\n")).toContain("en-only: m");
  });

  it("fails when a select expression has no default variant", async () => {
    const errors = await analyzeLocales(join(fixtures, "missing-default"));
    expect(errors.filter((error) => error.includes("junk: x =")).length).toBe(2);
  });

  it("fails when one message id appears in two files of one locale", async () => {
    const errors = await analyzeLocales(join(fixtures, "duplicate-id"));
    expect(errors.some((error) => error.includes("duplicate message id x"))).toBe(true);
  });
});
