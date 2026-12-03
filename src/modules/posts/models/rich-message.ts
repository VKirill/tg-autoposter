import type { ContentEntity, MediaItem, PostContentJson } from "./post-content-json.js";
import type { InlineMarkupJson } from "./post-content.js";

export type RichWarning = "rich_media_dropped" | "rich_buttons_dropped";

export type RichTextJson =
  | string
  | RichTextJson[]
  | {
      readonly type: string;
      readonly text?: RichTextJson;
      readonly url?: string;
      readonly user?: ContentEntity["user"];
      readonly custom_emoji_id?: string;
      readonly alternative_text?: string;
    };

export interface RichBlockJson {
  readonly type: string;
  readonly text?: RichTextJson;
  readonly photo?: { readonly type: "photo"; readonly media: string; readonly has_spoiler?: true };
  readonly video?: { readonly type: "video"; readonly media: string; readonly has_spoiler?: true };
}

export interface RichMessageJson {
  readonly blocks: RichBlockJson[];
}

export interface RichMessageBuild {
  readonly richMessage: RichMessageJson;
  readonly replyMarkup?: InlineMarkupJson;
  readonly warnings: RichWarning[];
}

interface Paragraph {
  readonly start: number;
  readonly end: number;
}

function contained(entity: ContentEntity, start: number, end: number): boolean {
  return entity.offset >= start && entity.offset + entity.length <= end;
}

function clean(parts: RichTextJson[]): RichTextJson {
  const flat = parts.filter((part) => part !== "");
  if (flat.length === 1) return flat[0] ?? "";
  return flat;
}

function wrapEntity(entity: ContentEntity, inner: RichTextJson, plain: string): RichTextJson {
  switch (entity.type) {
    case "bold":
    case "italic":
    case "underline":
    case "strikethrough":
    case "spoiler":
      return { type: entity.type, text: inner };
    case "code":
    case "pre":
      return { type: "code", text: inner };
    case "text_link":
      return entity.url ? { type: "url", text: inner, url: entity.url } : inner;
    case "text_mention":
      return entity.user ? { type: "text_mention", text: inner, user: entity.user } : inner;
    case "custom_emoji":
      return entity.custom_emoji_id
        ? { type: "custom_emoji", custom_emoji_id: entity.custom_emoji_id, alternative_text: plain }
        : inner;
    default:
      // URLs, mentions, hashtags, commands, e-mails and phone numbers are auto-detected.
      return inner;
  }
}

/** Formatted text of one slice; entity offsets are absolute UTF-16 offsets of the whole post. */
function richSlice(
  text: string,
  start: number,
  end: number,
  entities: readonly ContentEntity[],
): RichTextJson {
  const here = entities
    .filter((entity) => contained(entity, start, end))
    .sort((a, b) => a.offset - b.offset || b.length - a.length);
  const parts: RichTextJson[] = [];
  const used = new Set<ContentEntity>();
  let cursor = start;

  for (const entity of here) {
    if (used.has(entity)) continue;
    const entityStart = entity.offset;
    const entityEnd = entity.offset + entity.length;
    if (entityStart < cursor) continue;
    if (entityStart > cursor) parts.push(text.slice(cursor, entityStart));
    const plain = text.slice(entityStart, entityEnd);
    const nested = here.filter(
      (other) =>
        other !== entity && other.offset >= entityStart && other.offset + other.length <= entityEnd,
    );
    for (const other of nested) used.add(other);
    used.add(entity);
    parts.push(wrapEntity(entity, richSlice(text, entityStart, entityEnd, nested), plain));
    cursor = entityEnd;
  }
  if (cursor < end) parts.push(text.slice(cursor, end));
  return clean(parts);
}

function splitParagraphs(text: string): Paragraph[] {
  const result: Paragraph[] = [];
  const blank = /(?:\r?\n[ \t]*){2,}/g;
  let start = 0;
  for (let match = blank.exec(text); match; match = blank.exec(text)) {
    result.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  result.push({ start, end: text.length });
  return result.filter((part) => text.slice(part.start, part.end) !== "");
}

function mediaBlock(item: MediaItem): RichBlockJson | null {
  const spoiler = item.hasSpoiler ? { has_spoiler: true as const } : {};
  if (item.type === "photo") {
    return { type: "photo", photo: { type: "photo", media: item.fileId, ...spoiler } };
  }
  if (item.type === "video") {
    return { type: "video", video: { type: "video", media: item.fileId, ...spoiler } };
  }
  return null;
}

/** Telegram rich-message JSON for long posts: media first, then one paragraph per blank-line part. */
export function toRichMessage(
  content: PostContentJson,
  options: {
    readonly inlineKeyboard?: InlineMarkupJson;
    /** Kept as a parameter so tests pin the fallback if a Bot API version lacks reply_markup. */
    readonly replyMarkupSupported?: boolean;
  } = {},
): RichMessageBuild {
  const blocks: RichBlockJson[] = [];
  const warnings: RichWarning[] = [];
  const [firstMedia, ...restMedia] = content.media;
  if (firstMedia) {
    const block = mediaBlock(firstMedia);
    if (block) blocks.push(block);
    if (!block || restMedia.length > 0) warnings.push("rich_media_dropped");
  }
  for (const paragraph of splitParagraphs(content.text)) {
    blocks.push({
      type: "paragraph",
      text: richSlice(content.text, paragraph.start, paragraph.end, content.entities),
    });
  }

  let replyMarkup: InlineMarkupJson | undefined;
  if (options.inlineKeyboard && options.inlineKeyboard.inline_keyboard.length > 0) {
    if (options.replyMarkupSupported ?? true) replyMarkup = options.inlineKeyboard;
    else warnings.push("rich_buttons_dropped");
  }
  return { richMessage: { blocks }, ...(replyMarkup ? { replyMarkup } : {}), warnings };
}
