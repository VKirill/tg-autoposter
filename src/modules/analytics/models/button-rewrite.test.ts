import { describe, expect, it } from "vitest";

import { rewriteUrlButtons } from "./button-rewrite.js";

const BASE = "https://tg.example.com";

describe("rewriteUrlButtons", () => {
  const codeFor = (index: number, _url: string) => `https://tg.example.com/r/code${index}`;

  it("rewrites http and https urls only", () => {
    const rows = [
      [
        { text: "a", url: "https://shop.example.com/x" },
        { text: "b", url: "http://shop.example.com/y" },
      ],
    ];
    const rewritten = rewriteUrlButtons(rows, codeFor, BASE);
    expect(rewritten[0]?.[0]?.url).toBe("https://tg.example.com/r/code0");
    expect(rewritten[0]?.[1]?.url).toBe("https://tg.example.com/r/code1");
  });

  it("keeps tg:// links and non-url buttons untouched", () => {
    const rows = [[{ text: "a", url: "tg://resolve?domain=chan" }]];
    const rewritten = rewriteUrlButtons(rows, codeFor, BASE);
    expect(rewritten[0]?.[0]?.url).toBe("tg://resolve?domain=chan");
  });

  it("skips urls of the base url host", () => {
    const rows = [[{ text: "a", url: "https://tg.example.com/already" }]];
    const rewritten = rewriteUrlButtons(rows, codeFor, BASE);
    expect(rewritten[0]?.[0]?.url).toBe("https://tg.example.com/already");
  });

  it("counts the index row-major across rows", () => {
    const rows = [
      [{ text: "a", url: "https://a.example.com" }],
      [
        { text: "b", url: "tg://x" },
        { text: "c", url: "https://c.example.com" },
      ],
    ];
    const seen: [number, string][] = [];
    rewriteUrlButtons(
      rows,
      (index, url) => {
        seen.push([index, url]);
        return `${BASE}/r/x`;
      },
      BASE,
    );
    // The tg:// button consumes index 1 even though it is never rewritten.
    expect(seen).toEqual([
      [0, "https://a.example.com"],
      [2, "https://c.example.com"],
    ]);
  });

  it("keeps invalid urls untouched", () => {
    const rows = [[{ text: "a", url: "not a url" }]];
    expect(rewriteUrlButtons(rows, codeFor, BASE)[0]?.[0]?.url).toBe("not a url");
  });
});
