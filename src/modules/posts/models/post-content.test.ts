import { describe, expect, it } from "vitest";

import type { MediaItem, MediaType, PostContentJson } from "./post-content-json.js";
import {
  buildFromAlbum,
  buildFromMessage,
  toSendPlan,
  validate,
  type IncomingMessageLike,
} from "./post-content.js";

function file(id: string) {
  return { file_id: `file-${id}`, file_unique_id: `uniq-${id}` };
}

function content(patch: Partial<PostContentJson> = {}): PostContentJson {
  return {
    version: 1,
    text: "Hello",
    entities: [],
    media: [],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [1], mediaGroupId: null },
    ...patch,
  };
}

function media(type: MediaType, id: string = type): MediaItem {
  return { type, fileId: `file-${id}`, fileUniqueId: `uniq-${id}` };
}

function codes(c: PostContentJson, options?: Parameters<typeof validate>[1]): string[] {
  return validate(c, options).map((issue) => issue.code);
}

function built(m: IncomingMessageLike): PostContentJson {
  const result = buildFromMessage(m);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("buildFromMessage", () => {
  it("keeps text entities and maps link preview options", () => {
    const value = built({
      message_id: 5,
      text: "Bold link",
      entities: [
        { type: "bold", offset: 0, length: 4 },
        { type: "text_link", offset: 5, length: 4, url: "https://example.com" },
      ],
      link_preview_options: { url: "https://example.com", prefer_large_media: true },
    });
    expect(value.entities).toHaveLength(2);
    expect(value.entities[1]?.url).toBe("https://example.com");
    expect(value.linkPreview).toEqual({ url: "https://example.com", preferLargeMedia: true });
    expect(value.meta).toEqual({ sourceMessageIds: [5], mediaGroupId: null });
  });

  it("takes the largest photo, keeps the caption entities and the spoiler", () => {
    const value = built({
      message_id: 6,
      photo: [
        { ...file("s"), width: 90, height: 90 },
        { ...file("m"), width: 320, height: 320 },
        { ...file("l"), width: 1280, height: 1280, file_size: 1000 },
      ],
      caption: "Caption",
      caption_entities: [{ type: "italic", offset: 0, length: 7 }],
      has_media_spoiler: true,
    });
    expect(value.media).toEqual([
      {
        type: "photo",
        fileId: "file-l",
        fileUniqueId: "uniq-l",
        width: 1280,
        height: 1280,
        sizeBytes: 1000,
        hasSpoiler: true,
      },
    ]);
    expect(value.text).toBe("Caption");
    expect(value.entities).toEqual([{ type: "italic", offset: 0, length: 7 }]);
  });

  it.each(["video", "animation", "document", "audio", "voice"] as const)("reads %s", (type) => {
    const value = built({
      message_id: 7,
      [type]: { ...file(type), duration: 3, mime_type: "x/y", file_size: 10 },
    });
    expect(value.media).toEqual([
      {
        type,
        fileId: `file-${type}`,
        fileUniqueId: `uniq-${type}`,
        duration: 3,
        mimeType: "x/y",
        sizeBytes: 10,
      },
    ]);
  });

  it.each(["sticker", "poll"])("refuses a %s", (key) => {
    const result = buildFromMessage({ message_id: 8, [key]: {} });
    expect(result.ok ? null : result.error.code).toBe("unsupported_message");
  });

  it("keeps only url buttons", () => {
    const value = built({
      message_id: 9,
      text: "Buttons",
      reply_markup: {
        inline_keyboard: [
          [{ text: "Site", url: "https://example.com" }, { text: "Callback" }],
          [{ text: "Only callback" }],
        ],
      },
    });
    expect(value.buttons).toEqual([[{ text: "Site", url: "https://example.com" }]]);
  });
});

describe("buildFromAlbum", () => {
  it("sorts by message id and takes the first caption", () => {
    const photo = (id: number, caption?: string): IncomingMessageLike => ({
      message_id: id,
      media_group_id: "g1",
      photo: [{ ...file(String(id)), width: 10, height: 10 }],
      ...(caption ? { caption } : {}),
    });
    const result = buildFromAlbum([photo(12, "Second"), photo(10), photo(11, "First")]);
    if (!result.ok) throw new Error("album failed");
    expect(result.value.media.map((item) => item.fileId)).toEqual([
      "file-10",
      "file-11",
      "file-12",
    ]);
    expect(result.value.text).toBe("First");
    expect(result.value.meta).toEqual({ sourceMessageIds: [10, 11, 12], mediaGroupId: "g1" });
  });
});

describe("validate", () => {
  it("flags empty text", () => {
    expect(codes(content({ text: "  " }))).toEqual(["empty"]);
  });

  it("allows 4096 text characters and refuses 4097", () => {
    expect(codes(content({ text: "a".repeat(4096) }))).toEqual([]);
    expect(validate(content({ text: "a".repeat(4097) }))).toEqual([
      { code: "text_too_long", severity: "error", params: { length: 4097, limit: 4096 } },
    ]);
  });

  it("allows a 1024 caption and refuses 1025", () => {
    expect(codes(content({ text: "a".repeat(1024), media: [media("photo")] }))).toEqual([]);
    expect(validate(content({ text: "a".repeat(1025), media: [media("photo")] }))).toEqual([
      { code: "caption_too_long", severity: "error", params: { length: 1025, limit: 1024 } },
    ]);
  });

  it("counts emoji in UTF-16 units", () => {
    expect(codes(content({ text: "😀".repeat(512), media: [media("photo")] }))).toEqual([]);
    expect(codes(content({ text: "😀".repeat(513), media: [media("photo")] }))).toEqual([
      "caption_too_long",
    ]);
  });

  it("allows 10 media and refuses 11", () => {
    const ten = Array.from({ length: 10 }, (_, i) => media("photo", String(i)));
    expect(codes(content({ media: ten }))).toEqual([]);
    expect(codes(content({ media: [...ten, media("photo", "x")] }))).toEqual(["album_too_large"]);
  });

  it("checks album type rules", () => {
    expect(codes(content({ media: [media("document"), media("photo")] }))).toEqual([
      "album_mixed_documents",
    ]);
    expect(codes(content({ media: [media("audio", "a"), media("audio", "b")] }))).toEqual([]);
    expect(codes(content({ media: [media("photo"), media("animation")] }))).toEqual([
      "album_unsupported_media",
    ]);
    expect(
      validate(
        content({
          media: [media("photo", "a"), media("photo", "b")],
          buttons: [[{ text: "Go", url: "https://example.com" }]],
        }),
      ),
    ).toEqual([{ code: "album_buttons_dropped", severity: "warning", params: {} }]);
  });
});

describe("toSendPlan", () => {
  const options = { silent: true, protect: true, topicThreadId: 42 };
  const common = { disable_notification: true, protect_content: true, message_thread_id: 42 };

  it("sends text with sendMessage and buttons", () => {
    const buttons = [[{ text: "Go", url: "https://example.com" }]];
    expect(toSendPlan(content({ buttons, linkPreview: { isDisabled: true } }), options)).toEqual([
      {
        method: "sendMessage",
        params: {
          ...common,
          text: "Hello",
          entities: [],
          link_preview_options: { is_disabled: true },
          reply_markup: { inline_keyboard: buttons },
        },
      },
    ]);
  });

  it("sends one photo with its caption", () => {
    expect(toSendPlan(content({ media: [media("photo")] }), options)).toEqual([
      {
        method: "sendPhoto",
        params: { ...common, media: "file-photo", caption: "Hello", caption_entities: [] },
      },
    ]);
  });

  it("sends an album in one sendMediaGroup with the caption on the first item", () => {
    const plan = toSendPlan(
      content({ media: [media("photo", "a"), media("video", "b")] }),
      options,
    );
    expect(plan).toEqual([
      {
        method: "sendMediaGroup",
        params: {
          ...common,
          media: [
            { type: "photo", media: "file-a", caption: "Hello", caption_entities: [] },
            { type: "video", media: "file-b" },
          ],
        },
      },
    ]);
  });

  it("throws on blocking issues", () => {
    expect(() => toSendPlan(content({ text: "" }), {})).toThrow("content has blocking issues");
  });
});

describe("long-format validation", () => {
  const longText = "x".repeat(1100);

  it("none keeps the caption rule", () => {
    expect(codes(content({ text: longText, media: [media("photo")] }))).toEqual([
      "caption_too_long",
    ]);
  });

  it("link_preview allows a long text only with exactly one photo", () => {
    expect(
      codes(content({ text: longText, media: [media("photo")] }), { longFormat: "link_preview" }),
    ).toEqual([]);
    expect(
      codes(content({ text: longText, media: [media("video")] }), { longFormat: "link_preview" }),
    ).toEqual(["link_preview_needs_single_photo"]);
    expect(
      codes(content({ text: longText, media: [media("photo", "a"), media("photo", "b")] }), {
        longFormat: "link_preview",
      }),
    ).toEqual(["link_preview_needs_single_photo"]);
    expect(
      codes(content({ text: "x".repeat(4097), media: [media("photo")] }), {
        longFormat: "link_preview",
      }),
    ).toEqual(["text_too_long"]);
  });

  it("rich uses the product text cap instead of the caption cap", () => {
    expect(
      codes(content({ text: longText, media: [media("photo")] }), { longFormat: "rich" }),
    ).toEqual([]);
    expect(
      codes(content({ text: "x".repeat(16385), media: [media("photo")] }), { longFormat: "rich" }),
    ).toEqual(["text_too_long"]);
  });
});

describe("long-format send plans", () => {
  const longText = "x".repeat(1100);

  it("builds one sendMessage with the large above-text preview", () => {
    const plan = toSendPlan(
      content({
        text: longText,
        media: [media("photo")],
        linkPreview: { url: "https://example.test/m/token" },
      }),
      { longFormat: "link_preview" },
    );
    expect(plan).toEqual([
      {
        method: "sendMessage",
        params: {
          text: longText,
          entities: [],
          link_preview_options: {
            url: "https://example.test/m/token",
            prefer_large_media: true,
            show_above_text: true,
          },
        },
      },
    ]);
  });

  it("builds one sendRichMessage for the rich format", () => {
    const plan = toSendPlan(content({ text: longText, media: [media("photo")] }), {
      longFormat: "rich",
    });
    expect(plan).toHaveLength(1);
    expect(plan[0]?.method).toBe("sendRichMessage");
    expect(plan[0]?.params).toMatchObject({
      rich_message: {
        blocks: [
          { type: "photo", photo: { type: "photo", media: "file-photo" } },
          { type: "paragraph", text: longText },
        ],
      },
    });
  });
});
