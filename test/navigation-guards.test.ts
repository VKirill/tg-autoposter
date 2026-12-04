import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const modulesRoot = path.join(root, "src", "modules");

// Keep one entry per exception, with the reason that file can answer callbacks itself.
const UNGUARDED_WAIT_ALLOWLIST = new Map<string, string>([]);

function projectPath(file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

async function handlerFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return handlerFiles(file);
      return entry.isFile() && entry.name.endsWith(".ts") ? [file] : [];
    }),
  );
  return nested
    .flat()
    .filter((file) => file.split(path.sep).includes("handlers"))
    .sort();
}

function otherwiseProperty(argument: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(argument)) return false;
  return argument.properties.some((property) => {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) {
      return false;
    }
    const name = property.name;
    return (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === "otherwise";
  });
}

function waitCallName(node: ts.CallExpression): string {
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text;
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  return "";
}

function unguardedWaits(file: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2024, true);
  const violations: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const name = waitCallName(node);
      if (name === "waitFor" || name === "waitUntil") {
        const guarded = node.arguments.slice(1).some((argument) => otherwiseProperty(argument));
        if (!guarded) {
          const { line } = ts.getLineAndCharacterOfPosition(sourceFile, node.getStart(sourceFile));
          violations.push(`${projectPath(file)}:${line + 1} ${name}() misses otherwise`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

describe("navigation guards", () => {
  it("no handler sends an empty inline keyboard", async () => {
    const violations: string[] = [];
    for (const file of await handlerFiles(modulesRoot)) {
      const source = await readFile(file, "utf8");
      if (/inline_keyboard\s*:\s*\[\s*\]/.test(source)) violations.push(projectPath(file));
    }
    expect(violations).toEqual([]);
  });

  it("every filtered conversation wait answers stale callbacks", async () => {
    const violations: string[] = [];
    for (const file of await handlerFiles(modulesRoot)) {
      const relative = projectPath(file);
      if (UNGUARDED_WAIT_ALLOWLIST.has(relative)) continue;
      const source = await readFile(file, "utf8");
      if (!source.includes("createConversation") && !/\bwait(?:For|Until)\b/.test(source)) {
        continue;
      }
      violations.push(...unguardedWaits(file, source));
    }
    expect(violations).toEqual([]);
  });
});
