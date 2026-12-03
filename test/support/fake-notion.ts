import {
  NotionError,
  type NotionBlockLite,
  type NotionReader,
} from "../../src/infrastructure/notion/index.js";

export interface FakeNotionPage {
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly NotionBlockLite[];
}

export interface FakeNotionCall {
  readonly method: "verify" | "getPageTitle" | "listChildren";
  readonly blockId?: string;
}

export interface FakeNotion {
  readonly factory: (token: string) => NotionReader;
  readonly calls: readonly FakeNotionCall[];
  addPage(page: FakeNotionPage): void;
  acceptToken(token: string): void;
  clearCalls(): void;
}

function withoutChildren(block: NotionBlockLite): NotionBlockLite {
  const { children: _children, ...rest } = block;
  return rest;
}

/** In-memory `NotionReader` factory; accepted tokens live only in memory and are never logged. */
export function createFakeNotion(tokens: readonly string[] = []): FakeNotion {
  const acceptedTokens = new Set(tokens);
  const pages = new Map<string, FakeNotionPage>();
  const children = new Map<string, readonly NotionBlockLite[]>();
  const calls: FakeNotionCall[] = [];

  function indexBlocks(blocks: readonly NotionBlockLite[]): void {
    for (const block of blocks) {
      if (block.children) children.set(block.id, block.children);
      if (block.children) indexBlocks(block.children);
    }
  }

  function reader(token: string): NotionReader {
    return {
      async verify() {
        calls.push({ method: "verify" });
        if (!acceptedTokens.has(token)) throw new NotionError("notion_unauthorized");
      },
      async getPageTitle(pageId) {
        calls.push({ method: "getPageTitle", blockId: pageId });
        if (!acceptedTokens.has(token)) throw new NotionError("notion_unauthorized");
        const page = pages.get(pageId);
        if (!page) throw new NotionError("notion_not_found");
        return page.title;
      },
      async listChildren(blockId) {
        calls.push({ method: "listChildren", blockId });
        if (!acceptedTokens.has(token)) throw new NotionError("notion_unauthorized");
        const page = pages.get(blockId);
        const blocks = page?.blocks ?? children.get(blockId);
        if (!blocks) throw new NotionError("notion_not_found");
        return { results: blocks.map(withoutChildren), nextCursor: null };
      },
    };
  }

  return {
    factory: reader,
    calls,
    addPage(page) {
      pages.set(page.id, page);
      indexBlocks(page.blocks);
    },
    acceptToken(token) {
      acceptedTokens.add(token);
    },
    clearCalls() {
      calls.length = 0;
    },
  };
}

export function notionRich(
  plainText: string,
  options: { bold?: boolean; href?: string | null } = {},
): NotionBlockLite["richText"][number] {
  return {
    plainText,
    href: options.href ?? null,
    annotations: {
      bold: options.bold === true,
      italic: false,
      strikethrough: false,
      underline: false,
      code: false,
    },
  };
}

export function notionBlock(
  id: string,
  type: string,
  richText: readonly NotionBlockLite["richText"][number][],
  extra: Partial<NotionBlockLite> = {},
): NotionBlockLite {
  return {
    id,
    type,
    hasChildren: extra.children !== undefined && extra.children.length > 0,
    richText,
    ...extra,
  };
}
