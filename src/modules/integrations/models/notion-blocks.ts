import type { ContentEntity } from "../../posts/index.js";

export interface NotionRichTextInput {
  readonly plainText: string;
  readonly href: string | null;
  readonly annotations: {
    readonly bold: boolean;
    readonly italic: boolean;
    readonly strikethrough: boolean;
    readonly underline: boolean;
    readonly code: boolean;
  };
}

/** Same shape as `NotionBlockLite`, declared here so the pure model has no infrastructure imports. */
export interface NotionBlockInput {
  readonly id: string;
  readonly type: string;
  readonly hasChildren: boolean;
  readonly richText: readonly NotionRichTextInput[];
  readonly language?: string;
  readonly imageUrl?: string;
  readonly children?: readonly NotionBlockInput[];
}

export interface NotionContent {
  readonly text: string;
  readonly entities: ContentEntity[];
  readonly images: readonly { readonly url: string }[];
  readonly skipped: number;
}

const HEX32 = /^[0-9a-fA-F]{32}$/;
const DASHED_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ID_IN_PATH =
  /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{32}/g;

function dashed(hex: string): string {
  const clean = hex.replaceAll("-", "").toLowerCase();
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(
    16,
    20,
  )}-${clean.slice(20)}`;
}

function normalizeId(value: string): string | null {
  const trimmed = value.trim();
  if (DASHED_UUID.test(trimmed)) return trimmed.toLowerCase();
  if (HEX32.test(trimmed)) return dashed(trimmed);
  return null;
}

/** Extracts a Notion page id from the URLs users copy in the Notion app, or from a uuid. */
export function extractNotionPageId(input: string): string | null {
  const direct = normalizeId(input);
  if (direct) return direct;
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const pathMatches = [...url.pathname.matchAll(ID_IN_PATH)].map((match) => match[0]);
  const lastInPath = pathMatches.at(-1);
  if (lastInPath) return normalizeId(lastInPath);
  const parameter = url.searchParams.get("p");
  return parameter ? normalizeId(parameter) : null;
}

interface FlatBlock {
  readonly block: NotionBlockInput;
  readonly depth: number;
  readonly number: number;
}

function isListItem(type: string): boolean {
  return type === "bulleted_list_item" || type === "numbered_list_item";
}

function flatten(blocks: readonly NotionBlockInput[], depth: number, out: FlatBlock[]): void {
  let numbered = 0;
  for (const block of blocks) {
    if (block.type === "numbered_list_item") numbered += 1;
    else numbered = 0;
    out.push({ block, depth, number: numbered });
    if (isListItem(block.type) && block.children && depth < 2) {
      flatten(block.children, depth + 1, out);
    }
  }
}

function isHttpUrl(href: string | null): href is string {
  return href !== null && (href.startsWith("https://") || href.startsWith("http://"));
}

class Writer {
  text = "";
  readonly entities: ContentEntity[] = [];

  write(value: string): void {
    this.text += value;
  }

  entity(entity: ContentEntity): void {
    if (entity.length > 0) this.entities.push(entity);
  }

  richText(
    richText: readonly NotionRichTextInput[],
    covered: ReadonlySet<string> = new Set(),
  ): void {
    for (const part of richText) {
      const start = this.text.length;
      this.write(part.plainText);
      const length = part.plainText.length;
      const annotations = part.annotations;
      if (annotations.bold && !covered.has("bold")) {
        this.entity({ type: "bold", offset: start, length });
      }
      if (annotations.italic) this.entity({ type: "italic", offset: start, length });
      if (annotations.strikethrough) {
        this.entity({ type: "strikethrough", offset: start, length });
      }
      if (annotations.underline) this.entity({ type: "underline", offset: start, length });
      if (annotations.code && !covered.has("code")) {
        this.entity({ type: "code", offset: start, length });
      }
      if (isHttpUrl(part.href)) {
        this.entity({ type: "text_link", offset: start, length, url: part.href });
      }
    }
  }
}

type UnitKind = "list" | "block" | "invisible";

interface RenderedUnit {
  readonly kind: UnitKind;
  render(writer: Writer): void;
}

function unitOf(entry: FlatBlock): RenderedUnit {
  const { block, depth, number } = entry;
  const type = block.type;
  if (type === "image") {
    return { kind: "invisible", render: () => undefined };
  }
  if (type === "bulleted_list_item" || type === "numbered_list_item") {
    return {
      kind: "list",
      render(writer) {
        const marker = type === "bulleted_list_item" ? "• " : `${number}. `;
        writer.write(`${"  ".repeat(depth)}${marker}`);
        writer.richText(block.richText);
      },
    };
  }
  if (type === "paragraph") {
    return {
      kind: "block",
      render(writer) {
        writer.richText(block.richText);
      },
    };
  }
  if (type === "heading_1" || type === "heading_2" || type === "heading_3") {
    return {
      kind: "block",
      render(writer) {
        const start = writer.text.length;
        writer.richText(block.richText, new Set(["bold"]));
        writer.entity({ type: "bold", offset: start, length: writer.text.length - start });
      },
    };
  }
  if (type === "quote") {
    return {
      kind: "block",
      render(writer) {
        const start = writer.text.length;
        writer.richText(block.richText);
        writer.entity({ type: "blockquote", offset: start, length: writer.text.length - start });
      },
    };
  }
  if (type === "code") {
    return {
      kind: "block",
      render(writer) {
        const start = writer.text.length;
        writer.richText(block.richText, new Set(["code"]));
        writer.entity({
          type: "pre",
          offset: start,
          length: writer.text.length - start,
          ...(block.language ? { language: block.language } : {}),
        });
      },
    };
  }
  if (type === "divider") {
    return {
      kind: "block",
      render(writer) {
        writer.write("———");
      },
    };
  }
  return { kind: "invisible", render: () => undefined };
}

function supported(type: string): boolean {
  return (
    type === "paragraph" ||
    type === "heading_1" ||
    type === "heading_2" ||
    type === "heading_3" ||
    type === "bulleted_list_item" ||
    type === "numbered_list_item" ||
    type === "quote" ||
    type === "code" ||
    type === "divider" ||
    type === "image"
  );
}

/** Converts a Notion block tree to Telegram text entities plus the image URLs found in it. */
export function notionBlocksToContent(blocks: readonly NotionBlockInput[]): NotionContent {
  const flat: FlatBlock[] = [];
  flatten(blocks, 0, flat);
  const writer = new Writer();
  const images: { url: string }[] = [];
  let skipped = 0;
  let previousVisible: "list" | "block" | null = null;
  let hasVisible = false;

  for (const entry of flat) {
    const { block } = entry;
    if (!supported(block.type)) {
      skipped += 1;
      previousVisible = null;
      continue;
    }
    if (block.type === "image") {
      if (block.imageUrl) images.push({ url: block.imageUrl });
      else skipped += 1;
      previousVisible = null;
      continue;
    }

    const unit = unitOf(entry);
    if (hasVisible) {
      writer.write(previousVisible === "list" && unit.kind === "list" ? "\n" : "\n\n");
    }
    unit.render(writer);
    previousVisible = unit.kind === "list" ? "list" : "block";
    hasVisible = true;
  }

  return { text: writer.text, entities: writer.entities, images, skipped };
}
