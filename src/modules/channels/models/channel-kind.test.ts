import { describe, expect, it } from "vitest";

import { channelKindFromChat } from "./channel-kind.js";

describe("channelKindFromChat", () => {
  it.each([
    [{ type: "channel" }, "channel"],
    [{ type: "group" }, "group"],
    [{ type: "supergroup" }, "supergroup"],
    [{ type: "supergroup", is_forum: false }, "supergroup"],
    [{ type: "supergroup", is_forum: true }, "forum"],
    [{ type: "private" }, null],
    [{ type: "sender" }, null],
  ])("%j → %s", (chat, kind) => {
    expect(channelKindFromChat(chat)).toBe(kind);
  });
});
