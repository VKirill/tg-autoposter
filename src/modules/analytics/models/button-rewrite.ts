import type { PostContentJson } from "../../posts/index.js";

type ButtonRows = PostContentJson["buttons"];

/**
 * Rewrites eligible url buttons row-major through `codeFor(index, url)`.
 * Only `http:`/`https:` links whose host differs from the base url host change;
 * `tg://` links and every other protocol pass through untouched.
 */
export function rewriteUrlButtons(
  rows: ButtonRows,
  codeFor: (index: number, url: string) => string,
  baseUrl: string,
): ButtonRows {
  const baseHost = new URL(baseUrl).host;
  let index = 0;
  return rows.map((row) =>
    row.map((button) => {
      const current = index;
      index += 1;
      let parsed: URL;
      try {
        parsed = new URL(button.url);
      } catch {
        return button;
      }
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.host === baseHost
      ) {
        return button;
      }
      return { ...button, url: codeFor(current, button.url) };
    }),
  );
}
