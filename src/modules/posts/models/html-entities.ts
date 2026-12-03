import type { ContentEntity, PostContentJson } from "./post-content-json.js";

export type TextEntity = PostContentJson["entities"][number];

type SupportedType =
  "bold" | "italic" | "underline" | "strikethrough" | "code" | "pre" | "blockquote" | "text_link";

interface OpenEntity {
  readonly type: SupportedType;
  readonly start: number;
  readonly url?: string;
}

interface ParseState {
  text: string;
  readonly entities: ContentEntity[];
  readonly stack: OpenEntity[];
}

const TAG_TYPES: Readonly<Record<string, SupportedType>> = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  u: "underline",
  ins: "underline",
  s: "strikethrough",
  strike: "strikethrough",
  del: "strikethrough",
  code: "code",
  pre: "pre",
  blockquote: "blockquote",
  a: "text_link",
};

const ENTITY_TAG: Readonly<Record<Exclude<SupportedType, "text_link">, string>> = {
  bold: "b",
  italic: "i",
  underline: "u",
  strikethrough: "s",
  code: "code",
  pre: "pre",
  blockquote: "blockquote",
};

function decodeEntities(input: string): string {
  return input.replace(/&(lt|gt|amp|quot|#39|#\d+|#x[0-9a-f]+);/gi, (original, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "amp") return "&";
    if (lower === "quot") return '"';
    const decimal = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10);
    if (!Number.isInteger(decimal) || decimal < 0 || decimal > 0x10ffff) return original;
    try {
      return String.fromCodePoint(decimal);
    } catch {
      return original;
    }
  });
}

function escapeText(input: string): string {
  return input.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttribute(input: string): string {
  return escapeText(input).replaceAll('"', "&quot;");
}

function allowedUrl(url: string): boolean {
  return /^https?:/i.test(url) || /^tg:/i.test(url);
}

function parseAttributes(input: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const pattern = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
  for (const match of input.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes.set((match[1] ?? "").toLowerCase(), decodeEntities(value));
  }
  return attributes;
}

function closeEntity(state: ParseState, index: number, end: number): void {
  const open = state.stack.splice(index, 1)[0];
  if (!open || end <= open.start) return;
  state.entities.push({
    type: open.type,
    offset: open.start,
    length: end - open.start,
    ...(open.url ? { url: open.url } : {}),
  });
}

function closeTag(state: ParseState, type: SupportedType): void {
  for (let index = state.stack.length - 1; index >= 0; index -= 1) {
    if (state.stack[index]?.type === type) {
      closeEntity(state, index, state.text.length);
      return;
    }
  }
}

function openTag(state: ParseState, type: SupportedType, attributes: Map<string, string>): void {
  if (type === "text_link") {
    const url = attributes.get("href") ?? "";
    if (!allowedUrl(url)) return;
    state.stack.push({ type, start: state.text.length, url });
    return;
  }
  state.stack.push({ type, start: state.text.length });
}

function handleTag(state: ParseState, tag: string): void {
  const closing = /^<\//.test(tag);
  const body = tag.slice(closing ? 2 : 1, -1).trim();
  const name = (/^([a-zA-Z][\w-]*)/.exec(body)?.[1] ?? "").toLowerCase();
  if (!name) return;
  if (name === "br") {
    if (!closing) state.text += "\n";
    return;
  }
  if (name === "p") {
    if (!closing) state.text += "\n\n";
    return;
  }
  const type = TAG_TYPES[name];
  if (!type) return;
  if (closing) {
    closeTag(state, type);
    return;
  }
  const rest = body.slice(name.length).replace(/\/\s*$/, "");
  openTag(state, type, parseAttributes(rest));
}

function removeRange(
  state: { text: string; entities: ContentEntity[] },
  start: number,
  end: number,
): void {
  if (end <= start) return;
  const shift = end - start;
  const adjust = (position: number): number => {
    if (position <= start) return position;
    if (position >= end) return position - shift;
    return start;
  };
  state.entities = state.entities.flatMap((entity) => {
    const from = adjust(entity.offset);
    const to = adjust(entity.offset + entity.length);
    if (to <= from) return [];
    return [{ ...entity, offset: from, length: to - from }];
  });
  state.text = state.text.slice(0, start) + state.text.slice(end);
}

function sortEntities(entities: readonly ContentEntity[]): ContentEntity[] {
  return [...entities].sort(
    (a, b) =>
      a.offset - b.offset ||
      a.length - b.length ||
      a.type.localeCompare(b.type) ||
      (a.url ?? "").localeCompare(b.url ?? ""),
  );
}

function normalize(state: ParseState): { text: string; entities: TextEntity[] } {
  const mutable = { text: state.text, entities: [...state.entities] };
  const leading = /^\s+/.exec(mutable.text)?.[0].length ?? 0;
  removeRange(mutable, 0, leading);
  const trailing = /\s+$/.exec(mutable.text)?.[0].length ?? 0;
  if (trailing > 0) removeRange(mutable, mutable.text.length - trailing, mutable.text.length);

  const removals: Array<[number, number]> = [];
  for (const match of mutable.text.matchAll(/\n{3,}/g)) {
    const start = (match.index ?? 0) + 2;
    removals.push([start, (match.index ?? 0) + match[0].length]);
  }
  for (const [start, end] of removals.reverse()) removeRange(mutable, start, end);

  return {
    text: mutable.text,
    entities: sortEntities(mutable.entities).filter((entity) => entity.length > 0),
  };
}

/**
 * Parses the small HTML subset accepted from an LLM into Telegram text entities.
 * Offsets and lengths are JavaScript string indexes, which are UTF-16 code units.
 */
export function parseLimitedHtml(html: string): { text: string; entities: TextEntity[] } {
  const state: ParseState = { text: "", entities: [], stack: [] };
  let position = 0;
  while (position < html.length) {
    if (html[position] !== "<") {
      const next = html.indexOf("<", position);
      const end = next === -1 ? html.length : next;
      state.text += decodeEntities(html.slice(position, end));
      position = end;
      continue;
    }
    const close = html.indexOf(">", position + 1);
    const candidate = close === -1 ? "" : html.slice(position, close + 1);
    if (!/^<\/?[a-zA-Z][^>]*>$/.test(candidate)) {
      state.text += "<";
      position += 1;
      continue;
    }
    handleTag(state, candidate);
    position = close + 1;
  }
  for (let index = state.stack.length - 1; index >= 0; index -= 1) {
    closeEntity(state, index, state.text.length);
  }
  return normalize(state);
}

function supported(entity: ContentEntity): entity is ContentEntity & { type: SupportedType } {
  if (!Object.values(TAG_TYPES).includes(entity.type as SupportedType)) return false;
  if (entity.length <= 0 || entity.offset < 0) return false;
  return entity.type !== "text_link" || (entity.url !== undefined && allowedUrl(entity.url));
}

function openingTag(entity: ContentEntity & { type: SupportedType }): string {
  if (entity.type === "text_link") return `<a href="${escapeAttribute(entity.url ?? "")}">`;
  return `<${ENTITY_TAG[entity.type]}>`;
}

function closingTag(entity: ContentEntity & { type: SupportedType }): string {
  if (entity.type === "text_link") return "</a>";
  return `</${ENTITY_TAG[entity.type]}>`;
}

function renderRange(
  text: string,
  start: number,
  end: number,
  entities: readonly (ContentEntity & { type: SupportedType })[],
): string {
  const contained = entities.filter(
    (entity) => entity.offset >= start && entity.offset + entity.length <= end && entity.length > 0,
  );
  let output = "";
  let position = start;
  while (position < end) {
    const candidates = contained
      .filter((entity) => entity.offset === position)
      .sort(
        (a, b) =>
          b.length - a.length ||
          a.type.localeCompare(b.type) ||
          (a.url ?? "").localeCompare(b.url ?? ""),
      );
    const entity = candidates[0];
    if (!entity) {
      const next = contained.reduce(
        (smallest, candidate) =>
          candidate.offset > position ? Math.min(smallest, candidate.offset) : smallest,
        end,
      );
      output += escapeText(text.slice(position, next));
      position = Math.max(next, position + 1);
      continue;
    }
    const entityEnd = entity.offset + entity.length;
    const inner = renderRange(
      text,
      position,
      entityEnd,
      contained.filter((candidate) => candidate !== entity),
    );
    output += `${openingTag(entity)}${inner}${closingTag(entity)}`;
    position = entityEnd;
  }
  return output;
}

/** Serializes text entities back into the limited HTML subset; unknown types stay plain. */
export function toLimitedHtml(text: string, entities: readonly TextEntity[]): string {
  const usable = entities
    .filter((entity) => supported(entity) && entity.offset + entity.length <= text.length)
    .map((entity) => entity as ContentEntity & { type: SupportedType });
  return renderRange(text, 0, text.length, usable);
}
