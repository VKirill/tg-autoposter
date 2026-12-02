import { describe, expect, it } from "vitest";

import {
  hiddenContentSchema,
  isSingleEmoji,
  postDefaultsSchema,
  reactionsSchema,
  signatureSchema,
  storedKeyboardSchema,
  templateButtonRowsSchema,
  watermarkSchema,
} from "./template-values.js";

const button = (n: number) => ({ text: `B${n}`, url: `https://example.com/${n}` });

describe("signatureSchema", () => {
  it("accepts 512 UTF-16 units and rejects 513", () => {
    expect(signatureSchema.safeParse({ text: "a".repeat(512), entities: [] }).success).toBe(true);
    expect(signatureSchema.safeParse({ text: "a".repeat(513), entities: [] }).success).toBe(false);
  });

  it("counts an emoji as two units", () => {
    const text = `${"a".repeat(510)}😀`;
    expect(text.length).toBe(512);
    expect(signatureSchema.safeParse({ text, entities: [] }).success).toBe(true);
    expect(signatureSchema.safeParse({ text: `${text}a`, entities: [] }).success).toBe(false);
  });

  it("keeps entities", () => {
    const parsed = signatureSchema.parse({
      text: "Sub",
      entities: [{ type: "text_link", offset: 0, length: 3, url: "https://t.me/x" }],
    });
    expect(parsed.entities[0]?.url).toBe("https://t.me/x");
  });
});

describe("templateButtonRowsSchema", () => {
  it("accepts 8 buttons in a row and rejects 9", () => {
    const row = (n: number) => Array.from({ length: n }, (_, i) => button(i));
    expect(templateButtonRowsSchema.safeParse([row(8)]).success).toBe(true);
    expect(templateButtonRowsSchema.safeParse([row(9)]).success).toBe(false);
  });

  it("accepts 10 rows and rejects 11", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => [button(i)]);
    expect(templateButtonRowsSchema.safeParse(rows(10)).success).toBe(true);
    expect(templateButtonRowsSchema.safeParse(rows(11)).success).toBe(false);
  });

  it.each([
    ["https://example.com", true],
    ["http://example.com/a?b=1", true],
    ["tg://resolve?domain=x", true],
    ["javascript:alert(1)", false],
    ["ftp://example.com", false],
    ["example.com", false],
  ])("url %s → %s", (url, ok) => {
    expect(templateButtonRowsSchema.safeParse([[{ text: "Go", url }]]).success).toBe(ok);
  });

  it("rejects an empty text and a text over 64 characters", () => {
    expect(templateButtonRowsSchema.safeParse([[{ text: " ", url: "https://a.b" }]]).success).toBe(
      false,
    );
    expect(
      templateButtonRowsSchema.safeParse([[{ text: "x".repeat(65), url: "https://a.b" }]]).success,
    ).toBe(false);
  });
});

describe("reactionsSchema", () => {
  it("accepts up to 8 unique emojis", () => {
    expect(
      reactionsSchema.safeParse(["👍", "❤️", "🔥", "😂", "😮", "😢", "🙏", "👏"]).success,
    ).toBe(true);
  });

  it("rejects 9 emojis", () => {
    const nine = ["👍", "❤️", "🔥", "😂", "😮", "😢", "🙏", "👏", "🎉"];
    expect(reactionsSchema.safeParse(nine).success).toBe(false);
  });

  it("rejects a duplicate emoji", () => {
    expect(reactionsSchema.safeParse(["👍", "👍"]).success).toBe(false);
  });

  it.each([
    ["👍", true],
    ["👍🏽", true],
    ["❤️", true],
    ["👨‍👩‍👧", true],
    ["ab", false],
    ["a", false],
    ["👍👍", false],
    ["", false],
  ])("isSingleEmoji(%s) → %s", (value, ok) => {
    expect(isSingleEmoji(value)).toBe(ok);
  });
});

describe("watermarkSchema", () => {
  const base = { position: "bottom-right", opacityPercent: 60, scalePercent: 20 } as const;

  it("requires text for kind text", () => {
    expect(watermarkSchema.safeParse({ ...base, kind: "text" }).success).toBe(false);
    expect(watermarkSchema.safeParse({ ...base, kind: "text", text: "@channel" }).success).toBe(
      true,
    );
  });

  it("requires the image file and bot for kind image", () => {
    expect(watermarkSchema.safeParse({ ...base, kind: "image", imageFileId: "f" }).success).toBe(
      false,
    );
    const image = {
      ...base,
      kind: "image",
      imageFileId: "f",
      imageFileUniqueId: "u",
      imageBotId: "b",
    };
    expect(watermarkSchema.safeParse(image).success).toBe(true);
  });

  it("checks opacity, scale and position ranges", () => {
    const text = { ...base, kind: "text", text: "x" };
    expect(watermarkSchema.safeParse({ ...text, opacityPercent: 9 }).success).toBe(false);
    expect(watermarkSchema.safeParse({ ...text, opacityPercent: 101 }).success).toBe(false);
    expect(watermarkSchema.safeParse({ ...text, scalePercent: 4 }).success).toBe(false);
    expect(watermarkSchema.safeParse({ ...text, scalePercent: 51 }).success).toBe(false);
    expect(watermarkSchema.safeParse({ ...text, position: "left" }).success).toBe(false);
  });
});

describe("postDefaultsSchema", () => {
  it("accepts a partial set and nulls", () => {
    expect(postDefaultsSchema.safeParse({}).success).toBe(true);
    expect(postDefaultsSchema.safeParse({ pin: true, deleteAfterMinutes: null }).success).toBe(
      true,
    );
  });

  it("uses the lifecycle ranges", () => {
    expect(postDefaultsSchema.safeParse({ unpinAfterMinutes: 4 }).success).toBe(false);
    expect(postDefaultsSchema.safeParse({ deleteAfterMinutes: 43_201 }).success).toBe(false);
    expect(postDefaultsSchema.safeParse({ deleteAfterMinutes: 2870 }).success).toBe(true);
  });
});

describe("stored shapes", () => {
  it("parses a stored keyboard of every button kind", () => {
    const rows = [
      [{ kind: "url", text: "Site", url: "https://a.b" }],
      [
        { kind: "reaction", index: 0 },
        { kind: "reaction", index: 1 },
      ],
      [{ kind: "callback", text: "More", data: "hd|1|r" }],
    ];
    expect(storedKeyboardSchema.parse(rows)).toEqual(rows);
    expect(storedKeyboardSchema.safeParse([[{ kind: "reaction", index: -1 }]]).success).toBe(false);
  });

  it("limits hidden text to 4096 units", () => {
    expect(hiddenContentSchema.safeParse({ text: "x".repeat(4096), entities: [] }).success).toBe(
      true,
    );
    expect(hiddenContentSchema.safeParse({ text: "x".repeat(4097), entities: [] }).success).toBe(
      false,
    );
  });
});
