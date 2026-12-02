import { describe, expect, it } from "vitest";

import {
  applyTemplate,
  commentsUrl,
  toInlineKeyboard,
  type IssueLike,
  type PostContentLike,
  type TemplateView,
} from "./apply-template.js";

interface Content extends PostContentLike {
  readonly text: string;
  readonly entities: { type: string; offset: number; length: number; url?: string }[];
  readonly media: { type: string }[];
  readonly buttons: { text: string; url: string }[][];
  readonly version: 1;
}

const content = (overrides: Partial<Content> = {}): Content => ({
  version: 1,
  text: "Hello",
  entities: [],
  media: [],
  buttons: [],
  ...overrides,
});

/** The caption/text limits of the posts validator. */
function validate(c: PostContentLike): IssueLike[] {
  const limit = c.media.length === 0 ? 4096 : 1024;
  if (c.text.length <= limit) return [];
  return [
    {
      code: c.media.length === 0 ? "text_too_long" : "caption_too_long",
      severity: "error",
      params: { length: c.text.length, limit },
    },
  ];
}

const template = (overrides: Partial<TemplateView> = {}): TemplateView => ({
  signature: {
    text: "💭 Chat",
    entities: [{ type: "text_link", offset: 3, length: 4, url: "https://t.me/chat" }],
  },
  buttons: [[{ text: "Site", url: "https://example.com" }]],
  reactions: ["👍", "👎"],
  commentsButton: false,
  ...overrides,
});

const apply = (input: Partial<Parameters<typeof applyTemplate<Content>>[0]> = {}) =>
  applyTemplate<Content>({
    content: content(),
    template: template(),
    templateEnabled: true,
    postNumber: 7,
    purpose: "publish",
    validate,
    ...input,
  });

describe("applyTemplate: signature", () => {
  it("appends the signature and shifts its entities by UTF-16 units", () => {
    const text = "😀 Hi";
    const result = apply({
      content: content({ text, entities: [{ type: "bold", offset: 3, length: 2 }] }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.content.text).toBe("😀 Hi\n\n💭 Chat");
    // "😀 Hi\n\n" is 2 + 3 + 2 = 7 units.
    expect(result.value.content.entities).toEqual([
      { type: "bold", offset: 3, length: 2 },
      { type: "text_link", offset: 10, length: 4, url: "https://t.me/chat" },
    ]);
  });

  it("uses the signature alone for empty text", () => {
    const result = apply({ content: content({ text: "", media: [{ type: "photo" }] }) });
    expect(result.ok && result.value.content.text).toBe("💭 Chat");
    expect(result.ok && result.value.content.entities[0]?.offset).toBe(3);
  });

  it("reports caption overflow with the length including the signature", () => {
    const signature = { text: "s".repeat(40), entities: [] };
    const result = apply({
      content: content({ text: "c".repeat(1000), media: [{ type: "photo" }] }),
      template: template({ signature }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual([
      { code: "caption_too_long", severity: "error", params: { length: 1042, limit: 1024 } },
    ]);
  });

  it("leaves content and keyboard unchanged when the template is off", () => {
    const original = content({ buttons: [[{ text: "Own", url: "https://own.example" }]] });
    const result = apply({ content: original, templateEnabled: false });
    expect(result.ok && result.value.content).toBe(original);
    expect(result.ok && result.value.keyboard).toEqual([
      [{ kind: "url", text: "Own", url: "https://own.example" }],
    ]);
  });

  it("is identity without a template", () => {
    const result = apply({ template: null });
    expect(result.ok && result.value.content.text).toBe("Hello");
    expect(result.ok && result.value.keyboard).toEqual([]);
  });
});

describe("applyTemplate: keyboard", () => {
  it("orders post buttons, hidden, quiz, template buttons, reactions", () => {
    const result = apply({
      content: content({ buttons: [[{ text: "Own", url: "https://own.example" }]] }),
      hidden: { buttonText: "Read more" },
      quiz: { options: ["A", "B"] },
    });
    expect(result.ok && result.value.keyboard).toEqual([
      [{ kind: "url", text: "Own", url: "https://own.example" }],
      [{ kind: "callback", text: "Read more", data: "hd|7|r" }],
      [{ kind: "callback", text: "A", data: "qz|7|0" }],
      [{ kind: "callback", text: "B", data: "qz|7|1" }],
      [{ kind: "url", text: "Site", url: "https://example.com" }],
      [
        { kind: "reaction", index: 0 },
        { kind: "reaction", index: 1 },
      ],
    ]);
  });

  it("drops the keyboard of an album with a warning", () => {
    const result = apply({
      content: content({ media: [{ type: "photo" }, { type: "photo" }] }),
    });
    expect(result.ok && result.value.keyboard).toEqual([]);
    expect(result.ok && result.value.warnings).toEqual(["album_buttons_dropped"]);
  });

  it("an album without any buttons has no warning", () => {
    const result = apply({
      content: content({ media: [{ type: "photo" }, { type: "photo" }] }),
      templateEnabled: false,
    });
    expect(result.ok && result.value.warnings).toEqual([]);
  });

  it("preview buttons do nothing", () => {
    const result = apply({ purpose: "preview", hidden: { buttonText: "More" } });
    if (!result.ok) throw new Error("render failed");
    expect(result.value.keyboard[0]).toEqual([{ kind: "callback", text: "More", data: "pv|7|p" }]);
    const inline = toInlineKeyboard(result.value.keyboard, {
      postNumber: 7,
      emojis: ["👍", "👎"],
      counts: [3, 0],
      purpose: "preview",
    });
    expect(inline.at(-1)).toEqual([
      { text: "👍 3", callback_data: "pv|7|p" },
      { text: "👎", callback_data: "pv|7|p" },
    ]);
  });
});

describe("toInlineKeyboard", () => {
  it("renders reaction counters and skips unknown emoji indexes", () => {
    expect(
      toInlineKeyboard(
        [
          [
            { kind: "reaction", index: 0 },
            { kind: "reaction", index: 5 },
          ],
        ],
        { postNumber: 3, emojis: ["🔥"], counts: [1200], purpose: "publish" },
      ),
    ).toEqual([[{ text: "🔥 1.2K", callback_data: "rx|3|0" }]]);
  });
});

describe("commentsUrl", () => {
  it("uses the username of a public channel", () => {
    expect(commentsUrl({ username: "news", telegramChatId: -1001234, messageId: 5 })).toBe(
      "https://t.me/news/5?comment=1",
    );
  });

  it("uses the internal id of a private channel", () => {
    expect(commentsUrl({ username: null, telegramChatId: -1001234567890, messageId: 9 })).toBe(
      "https://t.me/c/1234567890/9?comment=1",
    );
  });
});
