import { describe, expect, it } from "vitest";

import { isErr, isOk } from "../../../shared/index.js";
import { BOT_STATUSES, BOT_TRANSITIONS, canTransition, checkTransition } from "./bot.js";

const PAIRS = BOT_STATUSES.flatMap((from) => BOT_STATUSES.map((to) => [from, to] as const));

describe("bot status transitions", () => {
  it("covers all 16 pairs", () => {
    expect(PAIRS).toHaveLength(16);
  });

  it.each(PAIRS)("%s → %s follows BOT_TRANSITIONS", (from, to) => {
    const allowed = BOT_TRANSITIONS[from].includes(to);
    expect(canTransition(from, to)).toBe(allowed);
    const result = checkTransition(from, to);
    if (allowed) {
      expect(isOk(result)).toBe(true);
    } else {
      expect(isErr(result)).toBe(true);
      if (isErr(result)) expect(result.error.code).toBe("bot_invalid_transition");
    }
  });
});
