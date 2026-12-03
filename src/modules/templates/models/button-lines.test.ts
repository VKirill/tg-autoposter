import { describe, expect, it } from "vitest";

import { formatButtonLines, parseButtonLines } from "./button-lines.js";

describe("parseButtonLines", () => {
  it("reads rows and buttons separated by |", () => {
    const result = parseButtonLines(
      "Chat - https://t.me/chat | Ask - https://t.me/ask\n\nSite - https://example.com",
    );
    expect(result).toEqual({
      ok: true,
      value: [
        [
          { text: "Chat", url: "https://t.me/chat" },
          { text: "Ask", url: "https://t.me/ask" },
        ],
        [{ text: "Site", url: "https://example.com" }],
      ],
    });
  });

  it("splits at the last separator, so the text may contain ' - '", () => {
    const result = parseButtonLines("Q - A - session - tg://resolve?domain=x");
    expect(result.ok && result.value).toEqual([
      [{ text: "Q - A - session", url: "tg://resolve?domain=x" }],
    ]);
  });

  it("reports a missing URL with its line number", () => {
    expect(parseButtonLines("Ok - https://a.b\nBroken")).toEqual({
      ok: false,
      error: [{ line: 2, code: "button_line_format" }],
    });
  });

  it("rejects javascript: links and long texts", () => {
    expect(parseButtonLines("X - javascript:alert(1)")).toEqual({
      ok: false,
      error: [{ line: 1, code: "button_url_invalid" }],
    });
    expect(parseButtonLines(`${"x".repeat(65)} - https://a.b`)).toEqual({
      ok: false,
      error: [{ line: 1, code: "button_text_length" }],
    });
  });

  it("rejects 9 buttons in a row and 11 rows", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `B${i} - https://a.b/${i}`).join(" | ");
    expect(parseButtonLines(nine)).toEqual({
      ok: false,
      error: [{ line: 1, code: "button_row_too_long" }],
    });
    const eleven = Array.from({ length: 11 }, (_, i) => `B${i} - https://a.b/${i}`).join("\n");
    expect(parseButtonLines(eleven)).toEqual({
      ok: false,
      error: [{ line: 0, code: "button_rows_too_many" }],
    });
  });

  it("formatButtonLines round-trips", () => {
    const rows = [
      [
        { text: "A - B", url: "https://a.b" },
        { text: "C", url: "tg://resolve?domain=c" },
      ],
      [{ text: "D", url: "http://d.e/f?g=1" }],
    ];
    expect(parseButtonLines(formatButtonLines(rows))).toEqual({ ok: true, value: rows });
  });
});
