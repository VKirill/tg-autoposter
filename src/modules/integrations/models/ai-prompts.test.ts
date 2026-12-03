import { describe, expect, it } from "vitest";

import type { PostContentJson } from "../../posts/index.js";
import {
  buildGeneratePrompt,
  buildHeadlinesPrompt,
  parseHeadlines,
  prependHeadline,
} from "./ai-prompts.js";

function jsonOf(headlines: unknown): string {
  return JSON.stringify({ headlines });
}

describe("parseHeadlines", () => {
  it("accepts exactly five non-empty headlines and trims them", () => {
    expect(parseHeadlines(jsonOf([" a ", "b", "c", "d", "e"]))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("rejects four, six and over-long headlines", () => {
    expect(parseHeadlines(jsonOf(["a", "b", "c", "d"]))).toBeNull();
    expect(parseHeadlines(jsonOf(["a", "b", "c", "d", "e", "f"]))).toBeNull();
    expect(parseHeadlines(jsonOf(["a", "b", "c", "d", "x".repeat(121)]))).toBeNull();
    expect(parseHeadlines("not json")).toBeNull();
  });
});

describe("prompt builders", () => {
  it("uses json wording and an example in the headline prompt", () => {
    const prompt = buildHeadlinesPrompt({ html: "<b>post</b>" });
    expect(prompt.system).toContain("json");
    expect(prompt.system).toContain('{"headlines":["…","…","…","…","…"]}');
    expect(prompt.system).toContain("answer in the language of the input");
    expect(prompt.system).toContain("no Markdown");
  });

  it("truncates generation examples to five times 1500 characters", () => {
    const long = "x".repeat(1600);
    const prompt = buildGeneratePrompt({
      brief: "brief",
      examples: [long, "2", "3", "4", "5", "6"],
    });
    expect(prompt.user).toContain("Example 5");
    expect(prompt.user).not.toContain("Example 6");
    expect(prompt.user).toContain("x".repeat(1500));
    expect(prompt.user).not.toContain("x".repeat(1501));
  });
});

describe("prependHeadline", () => {
  it("adds a bold first line and shifts entities", () => {
    const content: PostContentJson = {
      version: 1,
      text: "body",
      entities: [{ type: "italic", offset: 1, length: 2 }],
      media: [],
      linkPreview: null,
      buttons: [],
      showCaptionAboveMedia: false,
      meta: { sourceMessageIds: [], mediaGroupId: null },
    };
    const shifted = prependHeadline(content, "Заголовок");
    expect(shifted.text).toBe("Заголовок\n\nbody");
    expect(shifted.entities).toEqual([
      { type: "bold", offset: 0, length: "Заголовок".length },
      { type: "italic", offset: 1 + "Заголовок".length + 2, length: 2 },
    ]);
    expect(content.text).toBe("body");
  });
});
