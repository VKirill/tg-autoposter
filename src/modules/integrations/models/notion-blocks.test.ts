import { describe, expect, it } from "vitest";

import {
  extractNotionPageId,
  notionBlocksToContent,
  type NotionBlockInput,
  type NotionRichTextInput,
} from "./notion-blocks.js";

const plainAnnotations = {
  bold: false,
  italic: false,
  strikethrough: false,
  underline: false,
  code: false,
};

function rich(
  plainText: string,
  annotations: Partial<typeof plainAnnotations> = {},
  href: string | null = null,
): NotionRichTextInput {
  return { plainText, href, annotations: { ...plainAnnotations, ...annotations } };
}

function block(
  type: string,
  richText: readonly NotionRichTextInput[] = [],
  extra: Partial<NotionBlockInput> = {},
): NotionBlockInput {
  return {
    id: `${type}-id`,
    type,
    hasChildren: extra.children !== undefined,
    richText,
    ...extra,
  };
}

describe("extractNotionPageId", () => {
  it("extracts the last 32-hex group from a workspace URL path", () => {
    expect(
      extractNotionPageId(
        "https://www.notion.so/ws/My-Page-0123456789abcdef0123456789abcdef?pvs=4",
      ),
    ).toBe("01234567-89ab-cdef-0123-456789abcdef");
  });

  it("extracts the p query parameter", () => {
    expect(
      extractNotionPageId("https://www.notion.so/page?p=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    ).toBe("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
  });

  it("accepts a dashed uuid and normalizes it to lowercase", () => {
    expect(extractNotionPageId("AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA")).toBe(
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    );
  });

  it("rejects input without a page id", () => {
    expect(extractNotionPageId("https://www.notion.so/workspace/no-id-here")).toBeNull();
    expect(extractNotionPageId("not a notion link")).toBeNull();
  });
});

describe("notionBlocksToContent", () => {
  it("converts headings, paragraph, quote, code, divider and images", () => {
    const result = notionBlocksToContent([
      block("heading_1", [rich("Title")]),
      block("paragraph", [rich("Body")]),
      block("quote", [rich("Quoted")]),
      block("code", [rich("const x = 1")], { language: "typescript" }),
      block("divider"),
      block("image", [], { imageUrl: "https://img.example/1.png" }),
      block("image", [], { imageUrl: "https://img.example/2.png" }),
    ]);

    expect(result.text).toBe("Title\n\nBody\n\nQuoted\n\nconst x = 1\n\n———");
    expect(result.entities).toEqual([
      { type: "bold", offset: 0, length: 5 },
      { type: "blockquote", offset: 13, length: 6 },
      { type: "pre", offset: 21, length: 11, language: "typescript" },
    ]);
    expect(result.images).toEqual([
      { url: "https://img.example/1.png" },
      { url: "https://img.example/2.png" },
    ]);
    expect(result.skipped).toBe(0);
  });

  it.each(["heading_1", "heading_2", "heading_3"])("bolds the whole %s line", (type) => {
    const result = notionBlocksToContent([block(type, [rich("Title")])]);
    expect(result.entities).toEqual([{ type: "bold", offset: 0, length: 5 }]);
  });

  it("uses single newlines between consecutive list items and resets numbered lists", () => {
    const result = notionBlocksToContent([
      block("numbered_list_item", [rich("one")]),
      block("numbered_list_item", [rich("two")]),
      block("paragraph", [rich("break")]),
      block("numbered_list_item", [rich("again")]),
      block("bulleted_list_item", [rich("bullet")]),
    ]);

    expect(result.text).toBe("1. one\n2. two\n\nbreak\n\n1. again\n• bullet");
  });

  it("indents nested list children by two spaces per level", () => {
    const child = block("bulleted_list_item", [rich("child")], {
      children: [block("bulleted_list_item", [rich("grandchild")])],
    });
    const result = notionBlocksToContent([
      block("bulleted_list_item", [rich("parent")], { children: [child] }),
    ]);

    expect(result.text).toBe("• parent\n  • child\n    • grandchild");
  });

  it("maps annotations and links to UTF-16 entity offsets after an emoji", () => {
    const result = notionBlocksToContent([
      block("paragraph", [
        rich("😀"),
        rich("bold", { bold: true }),
        rich(" ital", { italic: true }),
        rich(" strike", { strikethrough: true }),
        rich(" under", { underline: true }),
        rich(" code", { code: true }),
        rich(" link", {}, "https://example.com"),
        rich(" bad", {}, "ftp://example.com"),
      ]),
    ]);

    expect(result.entities).toEqual([
      { type: "bold", offset: 2, length: 4 },
      { type: "italic", offset: 6, length: 5 },
      { type: "strikethrough", offset: 11, length: 7 },
      { type: "underline", offset: 18, length: 6 },
      { type: "code", offset: 24, length: 5 },
      { type: "text_link", offset: 29, length: 5, url: "https://example.com" },
    ]);
  });

  it("counts unsupported blocks", () => {
    const result = notionBlocksToContent([
      block("paragraph", [rich("before")]),
      block("bookmark"),
      block("table"),
      block("paragraph", [rich("after")]),
    ]);

    expect(result.text).toBe("before\n\nafter");
    expect(result.skipped).toBe(2);
  });
});
