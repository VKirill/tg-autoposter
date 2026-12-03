/** Stored post content. Field names of entities follow the Bot API so they pass through unchanged. */
export const MEDIA_TYPES = ["photo", "video", "animation", "document", "audio", "voice"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export interface ContentEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
  language?: string;
  custom_emoji_id?: string;
  user?: { id: number; is_bot: boolean; first_name: string; username?: string };
}

export interface MediaItem {
  type: MediaType;
  fileId: string;
  fileUniqueId: string;
  width?: number;
  height?: number;
  duration?: number;
  mimeType?: string;
  sizeBytes?: number;
  hasSpoiler?: boolean;
}

export interface LinkPreviewJson {
  url?: string;
  isDisabled?: boolean;
  preferLargeMedia?: boolean;
  preferSmallMedia?: boolean;
  showAboveText?: boolean;
}

export interface UrlButton {
  text: string;
  url: string;
}

/** Auxiliary import/capture data. Ignored by `toSendPlan`. */
export interface PostContentMeta {
  sourceMessageIds?: number[];
  mediaGroupId?: string | null;
  importSource?: "notion" | "telegram-archive";
  notionPageId?: string;
  originalChatId?: number;
  originalMessageId?: number;
  originalDate?: string;
  missingMedia?: boolean;
}

/** `text` is the message text when `media` is empty, otherwise the caption. */
export interface PostContentJson {
  version: 1;
  text: string;
  entities: ContentEntity[];
  media: MediaItem[];
  linkPreview: LinkPreviewJson | null;
  buttons: UrlButton[][];
  showCaptionAboveMedia: boolean;
  meta?: PostContentMeta;
}
