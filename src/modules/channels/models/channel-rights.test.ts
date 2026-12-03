import { describe, expect, it } from "vitest";

import {
  allowedActions,
  missingActions,
  snapshotFromChatMember,
  type BotRightName,
  type ChannelAction,
} from "./channel-rights.js";

/** Builds a member object outside the literal, as Telegram responses arrive. */
function member(fields: Record<string, unknown> & { status: string }) {
  return snapshotFromChatMember(fields);
}

function admin(...rights: BotRightName[]) {
  return snapshotFromChatMember({
    status: "administrator",
    ...Object.fromEntries(rights.map((right) => [right, true])),
  });
}

describe("snapshotFromChatMember", () => {
  it("copies only true rights and maps unknown status to left", () => {
    const snap = member({
      status: "administrator",
      can_post_messages: true,
      can_edit_messages: "yes",
    });
    expect(snap.rights.can_post_messages).toBe(true);
    expect(snap.rights.can_edit_messages).toBe(false);
    expect(snapshotFromChatMember({ status: "banned" }).status).toBe("left");
  });
});

describe("allowedActions", () => {
  it.each<[string, BotRightName[], ChannelAction[]]>([
    ["no rights", [], []],
    ["post only", ["can_post_messages"], ["publish", "edit", "delete"]],
    ["edit only", ["can_edit_messages"], ["edit", "pin"]],
    ["delete only", ["can_delete_messages"], ["delete"]],
    ["invite", ["can_invite_users"], ["invite"]],
    ["welcome", ["can_send_welcome_messages"], ["welcome"]],
    ["pin right is ignored", ["can_pin_messages"], []],
  ])("channel: %s", (_name, rights, expected) => {
    expect([...allowedActions("channel", admin(...rights))].sort()).toEqual([...expected].sort());
  });

  it.each<[string, BotRightName[], ChannelAction[]]>([
    ["admin without rights", [], ["publish", "edit", "delete"]],
    ["pin", ["can_pin_messages"], ["publish", "edit", "delete", "pin"]],
    ["edit right does not pin", ["can_edit_messages"], ["publish", "edit", "delete"]],
    ["invite", ["can_invite_users"], ["publish", "edit", "delete", "invite"]],
    ["welcome", ["can_send_welcome_messages"], ["publish", "edit", "delete", "welcome"]],
  ])("supergroup: %s", (_name, rights, expected) => {
    expect([...allowedActions("supergroup", admin(...rights))].sort()).toEqual(
      [...expected].sort(),
    );
  });

  it.each(["member", "restricted", "left", "kicked"])("%s → nothing", (status) => {
    const snap = member({ status, can_post_messages: true });
    expect(allowedActions("channel", snap).size).toBe(0);
    expect(allowedActions("forum", snap).size).toBe(0);
  });

  it("creator counts as administrator", () => {
    const snap = member({ status: "creator", can_post_messages: true });
    expect(allowedActions("channel", snap).has("publish")).toBe(true);
  });
});

describe("missingActions", () => {
  it("keeps the input order", () => {
    expect(missingActions("channel", admin(), ["welcome", "publish", "pin"])).toEqual([
      "welcome",
      "publish",
      "pin",
    ]);
    expect(missingActions("channel", admin("can_post_messages"), ["pin", "publish"])).toEqual([
      "pin",
    ]);
  });
});
