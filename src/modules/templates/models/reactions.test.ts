import { describe, expect, it } from "vitest";

import { applyVote, parseReactions, reactionLabel } from "./reactions.js";

describe("applyVote", () => {
  it("adds a first vote", () => {
    expect(applyVote(null, 1)).toEqual({ next: 1, deltas: [{ index: 1, delta: 1 }] });
  });

  it("withdraws the same vote", () => {
    expect(applyVote(1, 1)).toEqual({ next: null, deltas: [{ index: 1, delta: -1 }] });
  });

  it("moves the vote to another emoji", () => {
    expect(applyVote(0, 2)).toEqual({
      next: 2,
      deltas: [
        { index: 0, delta: -1 },
        { index: 2, delta: 1 },
      ],
    });
  });
});

describe("reactionLabel", () => {
  it.each([
    [0, "👍"],
    [7, "👍 7"],
    [999, "👍 999"],
    [1000, "👍 1K"],
    [1250, "👍 1.2K"],
    [15_400, "👍 15K"],
    [2_500_000, "👍 2.5M"],
  ])("%i → %s", (count, label) => {
    expect(reactionLabel("👍", count)).toBe(label);
  });
});

describe("parseReactions", () => {
  it("splits by spaces and by graphemes", () => {
    expect(parseReactions("👍 ❤️🔥")).toEqual({ ok: true, value: ["👍", "❤️", "🔥"] });
  });

  it("keeps a skin-tone emoji as one item", () => {
    expect(parseReactions("👍🏽 👎")).toEqual({ ok: true, value: ["👍🏽", "👎"] });
  });

  it("rejects text, duplicates, empty input and more than 8", () => {
    expect(parseReactions("ok")).toEqual({ ok: false, error: "reactions_invalid" });
    expect(parseReactions("👍 👍")).toEqual({ ok: false, error: "reactions_invalid" });
    expect(parseReactions("   ")).toEqual({ ok: false, error: "reactions_invalid" });
    expect(parseReactions("😀😁😂🤣😃😄😅😆😉")).toEqual({ ok: false, error: "reactions_invalid" });
  });
});
