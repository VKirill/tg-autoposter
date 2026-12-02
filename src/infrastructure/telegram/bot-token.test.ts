import { describe, expect, it } from "vitest";

import { botIdFromToken, isBotTokenFormat } from "./bot-token.js";

const VALID = "1000001:AAEhBOweik6ad9r_QXMENQjcrGbqCr4Kxyz";

describe("bot token format", () => {
  it("accepts a well-formed token", () => {
    expect(isBotTokenFormat(VALID)).toBe(true);
  });

  it.each(["abc", "123:short", ":AAEhBOweik6ad9r_QXMENQjcrGbqCr4Kxyz", `${VALID} `, ` ${VALID}`])(
    "rejects %j",
    (value) => {
      expect(isBotTokenFormat(value)).toBe(false);
    },
  );

  it("extracts the bot id", () => {
    expect(botIdFromToken(VALID)).toBe(1_000_001);
  });
});
