import { describe, expect, it } from "vitest";

import type { ContentEntity } from "./post-content-json.js";
import { parseLimitedHtml, toLimitedHtml } from "./html-entities.js";

function sorted(entities: readonly ContentEntity[]): ContentEntity[] {
  return [...entities].sort(
    (a, b) =>
      a.offset - b.offset ||
      a.length - b.length ||
      a.type.localeCompare(b.type) ||
      (a.url ?? "").localeCompare(b.url ?? ""),
  );
}

describe("parseLimitedHtml", () => {
  it("parses nested formatting as overlapping entities", () => {
    const parsed = parseLimitedHtml("<b><i>x</i></b>");
    expect(parsed.text).toBe("x");
    expect(sorted(parsed.entities)).toEqual([
      { type: "bold", offset: 0, length: 1 },
      { type: "italic", offset: 0, length: 1 },
    ]);
  });

  it("uses UTF-16 offsets after emoji", () => {
    const parsed = parseLimitedHtml("😀 <b>a</b>");
    expect(parsed.text).toBe("😀 a");
    expect(parsed.entities).toEqual([{ type: "bold", offset: 3, length: 1 }]);
  });

  it("decodes named and numeric entities", () => {
    expect(parseLimitedHtml("&lt;&gt;&amp;&quot;&#39;&#65;&#x42;").text).toBe(`<>&"'AB`);
  });

  it("drops javascript links but keeps their text", () => {
    expect(parseLimitedHtml('<a href="javascript:alert(1)">x</a>')).toEqual({
      text: "x",
      entities: [],
    });
  });

  it("keeps the text of unknown tags and drops the tags", () => {
    expect(parseLimitedHtml("<unknown>a <b>x</b></unknown>").text).toBe("a x");
  });

  it("supports links, breaks, paragraphs, trimming and newline collapsing", () => {
    const parsed = parseLimitedHtml(
      '  <p><a href="https://example.com">link</a><br/>next</p><p>end</p>\n\n\n ',
    );
    expect(parsed.text).toBe("link\nnext\n\nend");
    expect(parsed.entities).toEqual([
      { type: "text_link", offset: 0, length: 4, url: "https://example.com" },
    ]);
  });

  it("closes unclosed tags at the end", () => {
    expect(parseLimitedHtml("<b>bold").entities).toEqual([{ type: "bold", offset: 0, length: 4 }]);
  });
});

describe("toLimitedHtml", () => {
  it("escapes text and serializes nested entities", () => {
    const html = toLimitedHtml("<x>", [
      { type: "bold", offset: 0, length: 3 },
      { type: "italic", offset: 1, length: 1 },
    ]);
    expect(html).toBe("<b>&lt;<i>x</i>&gt;</b>");
    expect(parseLimitedHtml(html)).toEqual({
      text: "<x>",
      entities: sorted([
        { type: "bold", offset: 0, length: 3 },
        { type: "italic", offset: 1, length: 1 },
      ]),
    });
  });

  it("emits unsupported entity types as plain text", () => {
    expect(
      toLimitedHtml("hello", [{ type: "mention", offset: 0, length: 5 } as ContentEntity]),
    ).toBe("hello");
  });

  it("round trips generated nested samples", () => {
    const tags = [
      ["b", "bold"],
      ["i", "italic"],
      ["u", "underline"],
      ["s", "strikethrough"],
      ["code", "code"],
      ["pre", "pre"],
      ["blockquote", "blockquote"],
    ] as const;
    for (let index = 0; index < 20; index += 1) {
      const [outerTag] = tags[index % tags.length]!;
      const [innerTag] = tags[(index + 3) % tags.length]!;
      const input = `start ${index} <${outerTag}>outer <${innerTag}>in&amp;ner</${innerTag}> end</${outerTag}> <a href="https://example.com/${index}">link</a>`;
      const first = parseLimitedHtml(input);
      const second = parseLimitedHtml(toLimitedHtml(first.text, first.entities));
      expect(second.text, `sample ${index}`).toBe(first.text);
      expect(sorted(second.entities), `sample ${index}`).toEqual(sorted(first.entities));
    }
  });
});
