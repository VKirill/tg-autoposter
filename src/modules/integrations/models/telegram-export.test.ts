import { describe, expect, it } from "vitest";

import {
  exportMessageToContent,
  listSenders,
  noteTitle,
  parseExport,
  type ExportMessage,
  type ExportTextEntity,
} from "./telegram-export.js";

function entities(...parts: readonly [string, string][]): ExportTextEntity[] {
  return parts.map(([type, text]) => ({ type, text }));
}

function message(
  id: number,
  parts: readonly [string, string][],
  extra: Partial<ExportMessage> = {},
): ExportMessage {
  return {
    id,
    type: "message",
    date: "2024-01-01T12:00:00",
    from: "Sender",
    from_id: "user1",
    text_entities: entities(...parts),
    ...extra,
  };
}

describe("parseExport", () => {
  it("parses a Telegram Desktop export shape", () => {
    const parsed = parseExport({
      id: -1001234567890,
      name: "Old bot chat",
      type: "private_channel",
      messages: [message(1, [["plain", "hello"]])],
    });

    expect(parsed?.chatId).toBe(-1001234567890);
    expect(parsed?.chatName).toBe("Old bot chat");
    expect(parsed?.messages).toHaveLength(1);
  });

  it("rejects a non-export object", () => {
    expect(parseExport({ hello: "world" })).toBeNull();
    expect(parseExport(null)).toBeNull();
    expect(parseExport({ id: 1, name: "x", messages: [{ id: "bad" }] })).toBeNull();
  });
});

describe("listSenders", () => {
  it("counts only non-empty regular messages and sorts by count", () => {
    const senders = listSenders([
      message(1, [["plain", "one"]], { from: "User", from_id: "user1" }),
      message(2, [["plain", "two"]], { from: "Bot", from_id: "user2" }),
      message(3, [["plain", "three"]], { from: "Bot", from_id: "user2" }),
      message(4, [["plain", "four"]], { from: "User", from_id: "user1" }),
      message(5, [["plain", "five"]], { from: "Bot", from_id: "user2" }),
      message(6, [], { from: "Empty", from_id: "user3" }),
      { ...message(7, [["plain", "service"]]), type: "service" as const },
    ]);

    expect(senders).toEqual([
      { fromId: "user2", name: "Bot", count: 3 },
      { fromId: "user1", name: "User", count: 2 },
    ]);
  });

  it("keeps the first-seen order for equal counts and returns at most five", () => {
    const messages = Array.from({ length: 6 }, (_, index) =>
      message(index + 1, [["plain", "text"]], {
        from: `Sender ${index}`,
        from_id: `user${index}`,
      }),
    );

    const senders = listSenders(messages);
    expect(senders).toHaveLength(5);
    expect(senders.map((sender) => sender.fromId)).toEqual([
      "user0",
      "user1",
      "user2",
      "user3",
      "user4",
    ]);
  });
});

describe("exportMessageToContent", () => {
  it("maps formatting entities with UTF-16 offsets after an emoji", () => {
    const converted = exportMessageToContent(
      message(1, [
        ["plain", "😀"],
        ["bold", "bold"],
        ["italic", " it"],
        ["underline", " un"],
        ["strikethrough", " st"],
        ["spoiler", " sp"],
        ["code", " co"],
        ["blockquote", " quote"],
      ]),
    );

    expect(converted?.text).toBe("😀bold it un st sp co quote");
    expect(converted?.entities).toEqual([
      { type: "bold", offset: 2, length: 4 },
      { type: "italic", offset: 6, length: 3 },
      { type: "underline", offset: 9, length: 3 },
      { type: "strikethrough", offset: 12, length: 3 },
      { type: "spoiler", offset: 15, length: 3 },
      { type: "code", offset: 18, length: 3 },
      { type: "blockquote", offset: 21, length: 6 },
    ]);
  });

  it("keeps text_link href and pre language", () => {
    const converted = exportMessageToContent({
      ...message(1, []),
      text_entities: [
        { type: "plain", text: "see " },
        { type: "text_link", text: "here", href: "https://example.com" },
        { type: "pre", text: "code", language: "typescript" },
      ],
    });

    expect(converted?.entities).toEqual([
      { type: "text_link", offset: 4, length: 4, url: "https://example.com" },
      { type: "pre", offset: 8, length: 4, language: "typescript" },
    ]);
  });

  it("turns mention_name and other meta entities into plain text", () => {
    const converted = exportMessageToContent(
      message(1, [
        ["plain", "hi "],
        ["mention_name", "user"],
        ["hashtag", "#tag"],
      ]),
    );

    expect(converted?.text).toBe("hi user#tag");
    expect(converted?.entities).toEqual([]);
  });

  it("returns null for a media-only message", () => {
    expect(exportMessageToContent(message(1, [], { photo: "photos/1.jpg" }))).toBeNull();
  });

  it("marks text with attached media as missingMedia", () => {
    const converted = exportMessageToContent(
      message(1, [["plain", "caption"]], { file: "files/1.pdf" }),
    );

    expect(converted?.missingMedia).toBe(true);
    expect(converted?.text).toBe("caption");
  });

  it("does not mark plain text as missingMedia", () => {
    expect(exportMessageToContent(message(1, [["plain", "text"]]))?.missingMedia).toBe(false);
  });
});

describe("noteTitle", () => {
  it("uses the first non-empty line and truncates it to 60 characters", () => {
    const long = `  ${"x".repeat(80)}  `;
    expect(noteTitle(`\n\n${long}\nsecond`, false, "")).toBe("x".repeat(60));
  });

  it("adds the missing-media prefix", () => {
    expect(noteTitle("Caption", true, "[без медиа] ")).toBe("[без медиа] Caption");
  });
});
