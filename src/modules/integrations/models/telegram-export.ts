import { z } from "zod";

export interface ExportTextEntity {
  readonly type: string;
  readonly text: string;
  readonly href?: string;
  readonly language?: string;
}

/** One message of a Telegram Desktop JSON export. */
export interface ExportMessage {
  readonly id: number;
  readonly type: "message" | "service";
  readonly date: string;
  readonly from?: string | null;
  readonly from_id?: string;
  readonly text_entities: readonly ExportTextEntity[];
  readonly photo?: string;
  readonly file?: string;
  readonly media_type?: string;
  readonly sticker_emoji?: string;
}

export interface TelegramExport {
  readonly chatId: number;
  readonly chatName: string;
  readonly messages: ExportMessage[];
}

export interface ExportSender {
  readonly fromId: string;
  readonly name: string;
  readonly count: number;
}

export interface ExportContentEntity {
  readonly type: string;
  readonly offset: number;
  readonly length: number;
  readonly url?: string;
  readonly language?: string;
}

export interface ExportContent {
  readonly text: string;
  readonly entities: ExportContentEntity[];
  readonly missingMedia: boolean;
}

export interface ArchiveImportReport {
  readonly imported: number;
  readonly duplicates: number;
  readonly serviceSkipped: number;
  readonly emptySkipped: number;
  readonly missingMedia: number;
  readonly withIssues: number;
  readonly firstNote?: number;
  readonly lastNote?: number;
}

const textEntitySchema = z.object({
  type: z.string().min(1),
  text: z.string(),
  href: z.string().optional(),
  language: z.string().optional(),
});

const messageSchema = z.object({
  id: z.number().int(),
  type: z.enum(["message", "service"]),
  date: z.string(),
  from: z.string().nullish(),
  from_id: z.string().optional(),
  text_entities: z.array(textEntitySchema).optional().default([]),
  photo: z.string().optional(),
  file: z.string().optional(),
  media_type: z.string().optional(),
  sticker_emoji: z.string().optional(),
});

const exportSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  messages: z.array(messageSchema),
});

const PLAIN_TYPES = new Set([
  "plain",
  "link",
  "mention",
  "hashtag",
  "cashtag",
  "bot_command",
  "email",
  "phone",
  "bank_card",
  "mention_name",
  "custom_emoji",
]);

const FORMAT_TYPES = new Set([
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "spoiler",
  "code",
  "pre",
  "text_link",
  "blockquote",
]);

function textOf(message: ExportMessage): string {
  return message.text_entities.map((entity) => entity.text).join("");
}

/** Parses the outer shape of a Telegram Desktop JSON export; unknown extra keys are ignored. */
export function parseExport(json: unknown): TelegramExport | null {
  const parsed = exportSchema.safeParse(json);
  if (!parsed.success) return null;
  return {
    chatId: parsed.data.id,
    chatName: parsed.data.name,
    messages: parsed.data.messages,
  };
}

/** Top five senders with text messages, most active first. */
export function listSenders(messages: readonly ExportMessage[]): ExportSender[] {
  const senders = new Map<string, { name: string; count: number; firstAt: number }>();
  messages.forEach((message, index) => {
    if (message.type !== "message") return;
    if (textOf(message).trim() === "") return;
    const fromId = message.from_id;
    if (!fromId) return;
    const current = senders.get(fromId);
    if (current) {
      current.count += 1;
      return;
    }
    const name = message.from?.trim() || fromId;
    senders.set(fromId, { name, count: 1, firstAt: index });
  });
  return [...senders.entries()]
    .map(([fromId, sender]) => ({ fromId, name: sender.name, count: sender.count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return (senders.get(a.fromId)?.firstAt ?? 0) - (senders.get(b.fromId)?.firstAt ?? 0);
    })
    .slice(0, 5);
}

function hasMedia(message: ExportMessage): boolean {
  return (
    message.photo !== undefined ||
    message.file !== undefined ||
    message.media_type !== undefined ||
    message.sticker_emoji !== undefined
  );
}

function entityOf(
  part: ExportTextEntity,
  offset: number,
  length: number,
): ExportContentEntity | null {
  if (!FORMAT_TYPES.has(part.type) || PLAIN_TYPES.has(part.type) || length === 0) return null;
  if (part.type === "text_link") {
    return part.href ? { type: part.type, offset, length, url: part.href } : null;
  }
  if (part.type === "pre") {
    return {
      type: part.type,
      offset,
      length,
      ...(part.language ? { language: part.language } : {}),
    };
  }
  return { type: part.type, offset, length };
}

/**
 * Converts exported text entities into stored post entities.
 * Telegram entity offsets are UTF-16 code units, which are JavaScript string indices.
 */
export function exportMessageToContent(message: ExportMessage): ExportContent | null {
  const text = textOf(message);
  if (text.trim() === "") return null;
  const entities: ExportContentEntity[] = [];
  let offset = 0;
  for (const part of message.text_entities) {
    const length = part.text.length;
    const entity = entityOf(part, offset, length);
    if (entity) entities.push(entity);
    offset += length;
  }
  return { text, entities, missingMedia: hasMedia(message) };
}

/** Note title: first non-empty line, at most 60 UTF-16 units before the media prefix. */
export function noteTitle(text: string, missingMedia: boolean, prefix: string): string {
  const line = text
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate !== "");
  const title = (line ?? "").slice(0, 60);
  return missingMedia ? `${prefix}${title}` : title;
}
