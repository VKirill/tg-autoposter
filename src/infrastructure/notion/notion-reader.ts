import { APIResponseError, Client } from "@notionhq/client";

import type { Logger } from "../logger/index.js";

export interface NotionRichText {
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

export interface NotionBlockLite {
  readonly id: string;
  readonly type: string;
  readonly hasChildren: boolean;
  readonly richText: readonly NotionRichText[];
  readonly language?: string;
  readonly imageUrl?: string;
  readonly children?: readonly NotionBlockLite[];
}

export interface NotionReader {
  verify(): Promise<void>;
  getPageTitle(pageId: string): Promise<string | null>;
  listChildren(
    blockId: string,
    cursor?: string,
  ): Promise<{ results: NotionBlockLite[]; nextCursor: string | null }>;
}

export type NotionErrorCode =
  "notion_unauthorized" | "notion_not_found" | "notion_rate_limited" | "notion_unavailable";

export class NotionError extends Error {
  readonly code: NotionErrorCode;

  constructor(code: NotionErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "NotionError";
    this.code = code;
  }
}

export interface CreateNotionReaderOptions {
  readonly logger: Logger;
  readonly timeoutMs?: number;
}

function toNotionError(error: unknown): NotionError {
  if (APIResponseError.isAPIResponseError(error)) {
    if (error.code === "unauthorized")
      return new NotionError("notion_unauthorized", { cause: error });
    if (error.code === "object_not_found" || error.code === "restricted_resource") {
      return new NotionError("notion_not_found", { cause: error });
    }
    if (error.code === "rate_limited")
      return new NotionError("notion_rate_limited", { cause: error });
  }
  return new NotionError("notion_unavailable", { cause: error });
}

function richTextOf(value: unknown): NotionRichText[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== "object") return [];
    const rich = item as {
      plain_text?: unknown;
      href?: unknown;
      annotations?: {
        bold?: unknown;
        italic?: unknown;
        strikethrough?: unknown;
        underline?: unknown;
        code?: unknown;
      };
    };
    if (typeof rich.plain_text !== "string") return [];
    return [
      {
        plainText: rich.plain_text,
        href: typeof rich.href === "string" ? rich.href : null,
        annotations: {
          bold: rich.annotations?.bold === true,
          italic: rich.annotations?.italic === true,
          strikethrough: rich.annotations?.strikethrough === true,
          underline: rich.annotations?.underline === true,
          code: rich.annotations?.code === true,
        },
      },
    ];
  });
}

function imageUrlOf(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const image = value as {
    type?: unknown;
    external?: { url?: unknown };
    file?: { url?: unknown };
  };
  if (image.type === "external" && typeof image.external?.url === "string") {
    return image.external.url;
  }
  if (image.type === "file" && typeof image.file?.url === "string") return image.file.url;
  return undefined;
}

function blockToLite(value: unknown): NotionBlockLite[] {
  if (value === null || typeof value !== "object") return [];
  const block = value as Record<string, unknown> & {
    id?: unknown;
    type?: unknown;
    has_children?: unknown;
  };
  if (typeof block.id !== "string" || typeof block.type !== "string") return [];
  const type = block.type;
  const body = block[type];
  const content =
    body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const lite: NotionBlockLite = {
    id: block.id,
    type,
    hasChildren: block.has_children === true,
    richText: richTextOf(content.rich_text),
    ...(type === "code" && typeof content.language === "string"
      ? { language: content.language }
      : {}),
    ...(type === "image" ? { imageUrl: imageUrlOf(body) } : {}),
  };
  return [lite];
}

function pageTitleOf(page: unknown): string | null {
  if (page === null || typeof page !== "object" || !("properties" in page)) return null;
  const properties = (page as { properties?: unknown }).properties;
  if (properties === null || typeof properties !== "object") return null;
  for (const property of Object.values(properties)) {
    if (property === null || typeof property !== "object") continue;
    const candidate = property as { type?: unknown; title?: unknown };
    if (candidate.type !== "title" || !Array.isArray(candidate.title)) continue;
    const title = candidate.title
      .map((part) =>
        part !== null && typeof part === "object" && typeof part.plain_text === "string"
          ? part.plain_text
          : "",
      )
      .join("");
    return title === "" ? null : title;
  }
  return null;
}

/** Notion API adapter. SDK types stay inside infrastructure; modules see `NotionBlockLite`. */
export function createNotionReader(
  token: string,
  options: CreateNotionReaderOptions,
): NotionReader {
  const client = new Client({
    auth: token,
    notionVersion: "2025-09-03",
    timeoutMs: options.timeoutMs ?? 20_000,
  });
  const log = options.logger.child({ component: "notion" });

  async function call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const mapped = toNotionError(error);
      log.debug({ operation, code: mapped.code }, "notion api error");
      throw mapped;
    }
  }

  return {
    async verify() {
      await call("verify", async () => client.users.me({}));
    },

    async getPageTitle(pageId) {
      return call("getPageTitle", async () => {
        const page = await client.pages.retrieve({ page_id: pageId });
        return pageTitleOf(page);
      });
    },

    async listChildren(blockId, cursor) {
      return call("listChildren", async () => {
        const response = await client.blocks.children.list({
          block_id: blockId,
          ...(cursor ? { start_cursor: cursor } : {}),
          page_size: 100,
        });
        return {
          results: response.results.flatMap((block) => blockToLite(block)),
          nextCursor: response.next_cursor,
        };
      });
    },
  };
}
