import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

interface MarkdownPage {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly content: string;
}

function stripCodeBlocks(markdown: string): string {
  return markdown.replace(/^```[\s\S]*?^```\s*$/gm, "");
}

function slugify(heading: string): string {
  return heading
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

function headingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  for (const match of stripCodeBlocks(markdown).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slugify(match[1] ?? "");
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function markdownTargets(markdown: string): string[] {
  const targets: string[] = [];
  const linkPattern = /\[[^\]]+\]\((<[^>]+>|[^)\s]+)(?:\s+[^)]*)?\)/g;
  for (const match of stripCodeBlocks(markdown).matchAll(linkPattern)) {
    const raw = match[1] ?? "";
    targets.push(raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw);
  }
  return targets;
}

function decodeTarget(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

async function loadPages(): Promise<MarkdownPage[]> {
  const names = [
    "README.md",
    ...(await readdir(path.join(root, "docs")))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`),
  ];
  return Promise.all(
    names.map(async (relativePath) => ({
      relativePath,
      absolutePath: path.join(root, relativePath),
      content: await readFile(path.join(root, relativePath), "utf8"),
    })),
  );
}

describe("documentation links", () => {
  it("resolves every relative Markdown link and heading anchor", async () => {
    const pages = await loadPages();
    const slugsByPath = new Map(
      pages.map((page) => [path.resolve(page.absolutePath), headingSlugs(page.content)]),
    );
    const broken: string[] = [];

    for (const page of pages) {
      for (const rawTarget of markdownTargets(page.content)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(rawTarget) || rawTarget.startsWith("//")) continue;
        const target = decodeTarget(rawTarget);
        const hashIndex = target.indexOf("#");
        const linkPath = hashIndex === -1 ? target : target.slice(0, hashIndex);
        const anchor = hashIndex === -1 ? "" : target.slice(hashIndex + 1);
        if (linkPath === "" && anchor === "") continue;
        if (path.isAbsolute(linkPath)) {
          broken.push(`${page.relativePath}: absolute link ${rawTarget}`);
          continue;
        }

        const base =
          linkPath === ""
            ? page.absolutePath
            : path.join(path.dirname(page.absolutePath), linkPath);
        const resolved = path.resolve(base);
        let fileStat;
        try {
          fileStat = await stat(resolved);
        } catch {
          broken.push(`${page.relativePath}: missing target ${rawTarget}`);
          continue;
        }
        if (!fileStat.isFile()) {
          broken.push(`${page.relativePath}: target is not a file ${rawTarget}`);
          continue;
        }
        if (!anchor || !/\.md$/i.test(resolved)) continue;

        const slugs = slugsByPath.get(resolved) ?? headingSlugs(await readFile(resolved, "utf8"));
        if (!slugs.has(anchor)) {
          broken.push(`${page.relativePath}: missing anchor #${anchor} in ${linkPath}`);
        }
      }
    }

    expect(broken).toEqual([]);
  });
});
