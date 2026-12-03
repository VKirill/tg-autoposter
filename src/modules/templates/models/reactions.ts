import { err, ok, type Result } from "../../../shared/index.js";
import { reactionsSchema } from "./template-values.js";

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Splits `👍 ❤️🔥` into emojis (whitespace optional) and checks them. */
export function parseReactions(input: string): Result<string[], "reactions_invalid"> {
  const items = input
    .split(/\s+/)
    .flatMap((part) => [...graphemes.segment(part)].map((segment) => segment.segment))
    .filter((item) => item.trim() !== "");
  if (items.length === 0) return err("reactions_invalid");
  const parsed = reactionsSchema.safeParse(items);
  return parsed.success ? ok(parsed.data) : err("reactions_invalid");
}

/** `👍`, `👍 7`, `👍 1.2K`, `👍 3M`. */
export function reactionLabel(emoji: string, count: number): string {
  if (count <= 0) return emoji;
  if (count < 1000) return `${emoji} ${count}`;
  const [value, suffix] = count < 1_000_000 ? [count / 1000, "K"] : [count / 1_000_000, "M"];
  const short = value < 10 ? Math.floor(value * 10) / 10 : Math.floor(value);
  return `${emoji} ${String(short)}${suffix}`;
}

export interface VoteChange {
  /** The user's vote after the press; null when it was withdrawn. */
  readonly next: number | null;
  readonly deltas: readonly { readonly index: number; readonly delta: 1 | -1 }[];
}

/** Same emoji again withdraws the vote; another emoji moves it. */
export function applyVote(previous: number | null, chosen: number): VoteChange {
  if (previous === chosen) return { next: null, deltas: [{ index: chosen, delta: -1 }] };
  if (previous === null) return { next: chosen, deltas: [{ index: chosen, delta: 1 }] };
  return {
    next: chosen,
    deltas: [
      { index: previous, delta: -1 },
      { index: chosen, delta: 1 },
    ],
  };
}
