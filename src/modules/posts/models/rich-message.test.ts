import { describe, expect, it } from "vitest";

import type { PostContentJson } from "./post-content-json.js";
import { toRichMessage } from "./rich-message.js";

function content(patch: Partial<PostContentJson>): PostContentJson {
  return {
    version: 1,
    text: "",
    entities: [],
    media: [],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [1], mediaGroupId: null },
    ...patch,
  };
}

describe("toRichMessage", () => {
  it("builds a media block and paragraph blocks with re-based formatted entities", () => {
    const text = "Hello bold\n\nSecond link";
    const result = toRichMessage(
      content({
        text,
        entities: [
          { type: "bold", offset: 6, length: 4 },
          { type: "text_link", offset: 19, length: 4, url: "https://example.com" },
        ],
        media: [{ type: "photo", fileId: "photo-file", fileUniqueId: "photo-unique" }],
      }),
    );

    expect(result.warnings).toEqual([]);
    expect(result.richMessage).toEqual({
      blocks: [
        { type: "photo", photo: { type: "photo", media: "photo-file" } },
        { type: "paragraph", text: ["Hello ", { type: "bold", text: "bold" }] },
        {
          type: "paragraph",
          text: ["Second ", { type: "url", text: "link", url: "https://example.com" }],
        },
      ],
    });
  });

  it("drops unsupported media with a warning", () => {
    const result = toRichMessage(
      content({
        text: "Text",
        media: [{ type: "animation", fileId: "gif", fileUniqueId: "gif-u" }],
      }),
    );
    expect(result.warnings).toEqual(["rich_media_dropped"]);
    expect(result.richMessage.blocks).toEqual([{ type: "paragraph", text: "Text" }]);
  });

  it("passes the keyboard when rich messages support reply_markup", () => {
    const inlineKeyboard = { inline_keyboard: [[{ text: "Go", url: "https://example.com" }]] };
    const result = toRichMessage(content({ text: "Text" }), { inlineKeyboard });
    expect(result.replyMarkup).toEqual(inlineKeyboard);
    expect(result.warnings).toEqual([]);
  });

  it("pins the no-reply-markup fallback warning", () => {
    const inlineKeyboard = { inline_keyboard: [[{ text: "Go", url: "https://example.com" }]] };
    const result = toRichMessage(content({ text: "Text" }), {
      inlineKeyboard,
      replyMarkupSupported: false,
    });
    expect(result.replyMarkup).toBeUndefined();
    expect(result.warnings).toEqual(["rich_buttons_dropped"]);
  });
});
