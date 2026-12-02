import { err, ok, type Result } from "../../../shared/index.js";
import type {
  ContentEntity,
  LinkPreviewJson,
  MediaItem,
  MediaType,
  PostContentJson,
  UrlButton,
} from "./post-content-json.js";
import type { PostOptions } from "./post-options.js";
import { toRichMessage } from "./rich-message.js";

/** Telegram counts UTF-16 code units, the same units as entity offsets. */
export const TEXT_LIMIT = 4096;
export const CAPTION_LIMIT = 1024;
export const RICH_TEXT_MAX = 16384;
export const ALBUM_MIN = 2;
export const ALBUM_MAX = 10;

interface PhotoSizeLike {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

interface FileLike {
  file_id: string;
  file_unique_id: string;
  width?: number;
  height?: number;
  duration?: number;
  mime_type?: string;
  file_size?: number;
}

/** Structural subset of a Telegram `Message`, so models stay free of grammY. */
export interface IncomingMessageLike {
  message_id: number;
  text?: string;
  entities?: ContentEntity[];
  caption?: string;
  caption_entities?: ContentEntity[];
  photo?: PhotoSizeLike[];
  video?: FileLike;
  animation?: FileLike;
  document?: FileLike;
  audio?: FileLike;
  voice?: FileLike;
  media_group_id?: string;
  link_preview_options?: {
    is_disabled?: boolean;
    url?: string;
    prefer_small_media?: boolean;
    prefer_large_media?: boolean;
    show_above_text?: boolean;
  };
  reply_markup?: { inline_keyboard: { text: string; url?: string }[][] };
  has_media_spoiler?: boolean;
  show_caption_above_media?: boolean;
  sticker?: unknown;
  poll?: unknown;
  location?: unknown;
  contact?: unknown;
  video_note?: unknown;
  dice?: unknown;
  venue?: unknown;
  game?: unknown;
  story?: unknown;
  paid_media?: unknown;
}

export interface ContentBuildError {
  readonly code: "unsupported_message";
}

const SNAPSHOT_KEYS = [
  "message_id",
  "text",
  "entities",
  "caption",
  "caption_entities",
  "photo",
  "video",
  "animation",
  "document",
  "audio",
  "voice",
  "media_group_id",
  "link_preview_options",
  "reply_markup",
  "has_media_spoiler",
  "show_caption_above_media",
  "sticker",
  "poll",
  "location",
  "contact",
  "video_note",
  "dice",
  "venue",
  "game",
  "story",
  "paid_media",
] as const satisfies readonly (keyof IncomingMessageLike)[];

const UNSUPPORTED = [
  "sticker",
  "poll",
  "location",
  "contact",
  "video_note",
  "dice",
  "venue",
  "game",
  "story",
  "paid_media",
] as const satisfies readonly (keyof IncomingMessageLike)[];

const FILE_MEDIA: readonly Exclude<MediaType, "photo">[] = [
  "video",
  "animation",
  "document",
  "audio",
  "voice",
];

/** Keeps only the fields the content model reads (for the Redis album buffer). */
export function toMessageSnapshot(message: IncomingMessageLike): IncomingMessageLike {
  const source = message as unknown as Record<string, unknown>;
  const snapshot: Record<string, unknown> = {};
  for (const key of SNAPSHOT_KEYS) {
    if (source[key] !== undefined) snapshot[key] = source[key];
  }
  return snapshot as unknown as IncomingMessageLike;
}

function mediaOf(m: IncomingMessageLike): MediaItem[] {
  const spoiler = m.has_media_spoiler === true ? { hasSpoiler: true } : {};
  const largest = m.photo?.at(-1);
  if (largest) {
    return [
      {
        type: "photo",
        fileId: largest.file_id,
        fileUniqueId: largest.file_unique_id,
        width: largest.width,
        height: largest.height,
        ...(largest.file_size !== undefined ? { sizeBytes: largest.file_size } : {}),
        ...spoiler,
      },
    ];
  }
  for (const type of FILE_MEDIA) {
    const file = m[type];
    if (!file) continue;
    return [
      {
        type,
        fileId: file.file_id,
        fileUniqueId: file.file_unique_id,
        ...(file.width !== undefined ? { width: file.width } : {}),
        ...(file.height !== undefined ? { height: file.height } : {}),
        ...(file.duration !== undefined ? { duration: file.duration } : {}),
        ...(file.mime_type !== undefined ? { mimeType: file.mime_type } : {}),
        ...(file.file_size !== undefined ? { sizeBytes: file.file_size } : {}),
        ...spoiler,
      },
    ];
  }
  return [];
}

function linkPreviewOf(m: IncomingMessageLike): LinkPreviewJson | null {
  const options = m.link_preview_options;
  if (!options) return null;
  return {
    ...(options.url !== undefined ? { url: options.url } : {}),
    ...(options.is_disabled !== undefined ? { isDisabled: options.is_disabled } : {}),
    ...(options.prefer_large_media !== undefined
      ? { preferLargeMedia: options.prefer_large_media }
      : {}),
    ...(options.prefer_small_media !== undefined
      ? { preferSmallMedia: options.prefer_small_media }
      : {}),
    ...(options.show_above_text !== undefined ? { showAboveText: options.show_above_text } : {}),
  };
}

function urlButtonsOf(m: IncomingMessageLike): UrlButton[][] {
  return (m.reply_markup?.inline_keyboard ?? [])
    .map((row) =>
      row.flatMap((button) => (button.url ? [{ text: button.text, url: button.url }] : [])),
    )
    .filter((row) => row.length > 0);
}

function isUnsupported(m: IncomingMessageLike): boolean {
  return UNSUPPORTED.some((key) => m[key] !== undefined);
}

/** One Telegram message → post content; stickers, polls and similar are refused. */
export function buildFromMessage(
  m: IncomingMessageLike,
): Result<PostContentJson, ContentBuildError> {
  if (isUnsupported(m)) return err({ code: "unsupported_message" });
  return ok({
    version: 1,
    text: m.text ?? m.caption ?? "",
    entities: m.entities ?? m.caption_entities ?? [],
    media: mediaOf(m),
    linkPreview: linkPreviewOf(m),
    buttons: urlButtonsOf(m),
    showCaptionAboveMedia: m.show_caption_above_media === true,
    meta: { sourceMessageIds: [m.message_id], mediaGroupId: m.media_group_id ?? null },
  });
}

/** An album (messages of one `media_group_id`) → one post; caption from the first captioned item. */
export function buildFromAlbum(
  messages: readonly IncomingMessageLike[],
): Result<PostContentJson, ContentBuildError> {
  const sorted = [...messages].sort((a, b) => a.message_id - b.message_id);
  const media: MediaItem[] = [];
  for (const message of sorted) {
    if (isUnsupported(message)) return err({ code: "unsupported_message" });
    const items = mediaOf(message);
    if (items.length !== 1) return err({ code: "unsupported_message" });
    media.push(...items);
  }
  const captioned = sorted.find((message) => (message.caption ?? "") !== "");
  return ok({
    version: 1,
    text: captioned?.caption ?? "",
    entities: captioned?.caption_entities ?? [],
    media,
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: sorted.some((message) => message.show_caption_above_media === true),
    meta: {
      sourceMessageIds: sorted.map((message) => message.message_id),
      mediaGroupId: sorted[0]?.media_group_id ?? null,
    },
  });
}

export function utf16Length(s: string): number {
  return s.length;
}

export type ContentIssueCode =
  | "empty"
  | "text_too_long"
  | "caption_too_long"
  | "album_too_large"
  | "album_mixed_documents"
  | "album_unsupported_media"
  | "album_buttons_dropped"
  | "link_preview_needs_single_photo"
  | "preview_image_missing";

export interface ContentIssue {
  readonly code: ContentIssueCode;
  readonly severity: "error" | "warning";
  readonly params: Readonly<Record<string, number>>;
}

/** Telegram limits checked before scheduling. */
export interface ValidateOptions {
  readonly longFormat?: "none" | "link_preview" | "rich";
}

export function validate(content: PostContentJson, options: ValidateOptions = {}): ContentIssue[] {
  const issues: ContentIssue[] = [];
  const length = utf16Length(content.text);
  const count = content.media.length;
  const longFormat = options.longFormat ?? "none";
  if (count === 0) {
    if (content.text.trim() === "") issues.push({ code: "empty", severity: "error", params: {} });
    const limit = longFormat === "rich" ? RICH_TEXT_MAX : TEXT_LIMIT;
    if (length > limit) {
      issues.push({
        code: "text_too_long",
        severity: "error",
        params: { length, limit },
      });
    }
    if (longFormat === "link_preview") {
      issues.push({
        code: "link_preview_needs_single_photo",
        severity: "error",
        params: { count },
      });
    }
    return issues;
  }
  if (longFormat === "link_preview") {
    if (content.text.trim() === "") {
      issues.push({ code: "empty", severity: "error", params: {} });
    }
    if (length > TEXT_LIMIT) {
      issues.push({
        code: "text_too_long",
        severity: "error",
        params: { length, limit: TEXT_LIMIT },
      });
    }
    if (count !== 1 || content.media[0]?.type !== "photo") {
      issues.push({
        code: "link_preview_needs_single_photo",
        severity: "error",
        params: { count },
      });
    }
    return issues;
  }
  if (longFormat === "rich") {
    if (length > RICH_TEXT_MAX) {
      issues.push({
        code: "text_too_long",
        severity: "error",
        params: { length, limit: RICH_TEXT_MAX },
      });
    }
    return issues;
  }
  if (length > CAPTION_LIMIT) {
    issues.push({
      code: "caption_too_long",
      severity: "error",
      params: { length, limit: CAPTION_LIMIT },
    });
  }
  if (count > ALBUM_MAX) {
    issues.push({
      code: "album_too_large",
      severity: "error",
      params: { count, limit: ALBUM_MAX },
    });
  }
  if (count >= ALBUM_MIN) {
    const types = content.media.map((item) => item.type);
    const documents = types.filter((type) => type === "document").length;
    const audios = types.filter((type) => type === "audio").length;
    if ((documents > 0 && documents < count) || (audios > 0 && audios < count)) {
      issues.push({ code: "album_mixed_documents", severity: "error", params: {} });
    }
    if (types.some((type) => type === "animation" || type === "voice")) {
      issues.push({ code: "album_unsupported_media", severity: "error", params: {} });
    }
    if (content.buttons.length > 0) {
      issues.push({ code: "album_buttons_dropped", severity: "warning", params: {} });
    }
  }
  return issues;
}

export function hasBlockingIssues(issues: readonly ContentIssue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}

/** One inline button: a URL or callback button (template reactions, hidden text, quizzes). */
export interface InlineButtonJson {
  text: string;
  url?: string;
  callback_data?: string;
}

export interface InlineMarkupJson {
  inline_keyboard: InlineButtonJson[][];
}

export interface SendPlanExtras {
  /** Rendered keyboard; replaces `content.buttons`. Albums never get a keyboard. */
  readonly inlineKeyboard?: readonly (readonly InlineButtonJson[])[];
}

export interface InputMediaJson {
  type: MediaType;
  media: string;
  caption?: string;
  caption_entities?: ContentEntity[];
  has_spoiler?: true;
  show_caption_above_media?: true;
}

export interface CommonSendParams {
  disable_notification?: true;
  protect_content?: true;
  message_thread_id?: number;
}

export type SingleMediaMethod =
  "sendPhoto" | "sendVideo" | "sendAnimation" | "sendDocument" | "sendAudio" | "sendVoice";

export type SendStep =
  | {
      method: "sendMessage";
      params: CommonSendParams & {
        text: string;
        entities: ContentEntity[];
        link_preview_options?: Record<string, string | boolean>;
        reply_markup?: InlineMarkupJson;
      };
    }
  | {
      method: SingleMediaMethod;
      params: CommonSendParams & {
        media: string;
        caption?: string;
        caption_entities?: ContentEntity[];
        has_spoiler?: true;
        show_caption_above_media?: true;
        reply_markup?: InlineMarkupJson;
      };
    }
  | {
      method: "sendRichMessage";
      params: CommonSendParams & {
        rich_message: unknown;
        reply_markup?: InlineMarkupJson;
      };
    }
  | { method: "sendMediaGroup"; params: CommonSendParams & { media: InputMediaJson[] } };

export const SINGLE_MEDIA_METHOD: Readonly<Record<MediaType, SingleMediaMethod>> = {
  photo: "sendPhoto",
  video: "sendVideo",
  animation: "sendAnimation",
  document: "sendDocument",
  audio: "sendAudio",
  voice: "sendVoice",
};

function commonParams(options: PostOptions): CommonSendParams {
  return {
    ...(options.silent ? { disable_notification: true as const } : {}),
    ...(options.protect ? { protect_content: true as const } : {}),
    ...(typeof options.topicThreadId === "number"
      ? { message_thread_id: options.topicThreadId }
      : {}),
  };
}

function linkPreviewParams(preview: LinkPreviewJson): Record<string, string | boolean> {
  return {
    ...(preview.url !== undefined ? { url: preview.url } : {}),
    ...(preview.isDisabled !== undefined ? { is_disabled: preview.isDisabled } : {}),
    ...(preview.preferLargeMedia !== undefined
      ? { prefer_large_media: preview.preferLargeMedia }
      : {}),
    ...(preview.preferSmallMedia !== undefined
      ? { prefer_small_media: preview.preferSmallMedia }
      : {}),
    ...(preview.showAboveText !== undefined ? { show_above_text: preview.showAboveText } : {}),
  };
}

function captionParams(content: PostContentJson) {
  return content.text === "" ? {} : { caption: content.text, caption_entities: content.entities };
}

/** The exact Bot API calls that publish the content. */
export function toSendPlan(
  content: PostContentJson,
  options: PostOptions,
  extras: SendPlanExtras = {},
): SendStep[] {
  if (hasBlockingIssues(validate(content, { longFormat: options.longFormat ?? "none" }))) {
    throw new Error("content has blocking issues");
  }
  const common = commonParams(options);
  const rows: InlineButtonJson[][] = extras.inlineKeyboard
    ? extras.inlineKeyboard.map((row) => row.map((b) => ({ ...b })))
    : content.buttons.map((row) => row.map((b) => ({ text: b.text, url: b.url })));
  const markup: InlineMarkupJson | undefined =
    rows.length > 0 ? { inline_keyboard: rows } : undefined;
  const aboveMedia = content.showCaptionAboveMedia
    ? { show_caption_above_media: true as const }
    : {};

  const longFormat = options.longFormat ?? "none";
  if (longFormat === "link_preview") {
    return [
      {
        method: "sendMessage",
        params: {
          ...common,
          text: content.text,
          entities: content.entities,
          link_preview_options: {
            ...(content.linkPreview?.url ? { url: content.linkPreview.url } : {}),
            prefer_large_media: true,
            show_above_text: true,
          },
          ...(markup ? { reply_markup: markup } : {}),
        },
      },
    ];
  }
  if (longFormat === "rich") {
    const rich = toRichMessage(content, markup ? { inlineKeyboard: markup } : {});
    return [
      {
        method: "sendRichMessage",
        params: {
          ...common,
          rich_message: rich.richMessage,
          ...(rich.replyMarkup ? { reply_markup: rich.replyMarkup } : {}),
        },
      },
    ];
  }

  const [single, ...rest] = content.media;
  if (!single) {
    return [
      {
        method: "sendMessage",
        params: {
          ...common,
          text: content.text,
          entities: content.entities,
          ...(content.linkPreview
            ? { link_preview_options: linkPreviewParams(content.linkPreview) }
            : {}),
          ...(markup ? { reply_markup: markup } : {}),
        },
      },
    ];
  }
  if (rest.length === 0) {
    return [
      {
        method: SINGLE_MEDIA_METHOD[single.type],
        params: {
          ...common,
          media: single.fileId,
          ...captionParams(content),
          ...(single.hasSpoiler ? { has_spoiler: true as const } : {}),
          ...aboveMedia,
          ...(markup ? { reply_markup: markup } : {}),
        },
      },
    ];
  }
  return [
    {
      method: "sendMediaGroup",
      params: {
        ...common,
        media: content.media.map((item, index) => ({
          type: item.type,
          media: item.fileId,
          ...(index === 0 ? captionParams(content) : {}),
          ...(item.hasSpoiler ? { has_spoiler: true as const } : {}),
          ...(index === 0 ? aboveMedia : {}),
        })),
      },
    },
  ];
}

/** New text with its entities; media and buttons stay. */
export function replaceText(
  content: PostContentJson,
  text: string,
  entities: ContentEntity[],
): PostContentJson {
  return { ...content, text, entities };
}

/** True when both contents hold the same files in the same order. */
export function sameMedia(a: PostContentJson, b: PostContentJson): boolean {
  return (
    a.media.length === b.media.length &&
    a.media.every((item, index) => item.fileUniqueId === b.media[index]?.fileUniqueId)
  );
}
