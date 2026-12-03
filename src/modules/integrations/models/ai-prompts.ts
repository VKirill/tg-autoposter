import type { PostContentJson } from "../../posts/index.js";

export interface AiPrompt {
  readonly system: string;
  readonly user: string;
}

const HTML_RULE =
  "output only the HTML subset b i u s a code pre blockquote; no Markdown; no preface";
const LANGUAGE_RULE = "answer in the language of the input";

export function buildShortenPrompt(input: { html: string; targetLength: number }): AiPrompt {
  return {
    system: [
      "You shorten Telegram channel posts while preserving their meaning, links and calls to action.",
      `${LANGUAGE_RULE}; ${HTML_RULE}.`,
      `The visible text must be at most ${input.targetLength} characters, HTML tags not included.`,
    ].join(" "),
    user: `Shorten this post to at most ${input.targetLength} visible characters:\n${input.html}`,
  };
}

export function buildHeadlinesPrompt(input: { html: string }): AiPrompt {
  return {
    system: [
      "You write strong Telegram post headlines.",
      `${LANGUAGE_RULE}; ${HTML_RULE}.`,
      "Return exactly 5 different headline variants as json, each no longer than 120 characters.",
      'Use this json shape exactly: {"headlines":["…","…","…","…","…"]}',
    ].join(" "),
    user: `Write 5 headline variants for this post:\n${input.html}`,
  };
}

export function buildGeneratePrompt(input: { brief: string; examples: string[] }): AiPrompt {
  const examples = input.examples.slice(0, 5).map((example) => example.slice(0, 1500));
  const style =
    examples.length === 0
      ? "No channel examples are available; use a clear channel-post style."
      : `Match the style of these recent channel posts:\n${examples
          .map((example, index) => `Example ${index + 1}:\n${example}`)
          .join("\n\n")}`;
  return {
    system: [
      "You write Telegram channel posts from an editor's brief.",
      `${LANGUAGE_RULE}; ${HTML_RULE}.`,
      "Write one complete post, not an explanation.",
    ].join(" "),
    user: `${style}\n\nBrief:\n${input.brief}`,
  };
}

/** Parses the JSON-mode headline answer; anything but exactly 5 usable strings is invalid. */
export function parseHeadlines(json: string): string[] | null {
  try {
    const value = JSON.parse(json) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const headlines = (value as { headlines?: unknown }).headlines;
    if (!Array.isArray(headlines) || headlines.length !== 5) return null;
    const parsed = headlines.map((headline) =>
      typeof headline === "string" ? headline.trim() : "",
    );
    if (parsed.some((headline) => headline === "" || headline.length > 120)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Adds a bold headline before existing content and shifts every existing entity after it. */
export function prependHeadline(content: PostContentJson, headline: string): PostContentJson {
  const shift = headline.length + 2;
  return {
    ...content,
    text: `${headline}\n\n${content.text}`,
    entities: [
      { type: "bold", offset: 0, length: headline.length },
      ...content.entities.map((entity) => ({
        ...entity,
        offset: entity.offset + shift,
      })),
    ],
  };
}
