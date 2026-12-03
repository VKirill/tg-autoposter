import type { Chat, Update, User } from "grammy/types";

import { privateText, tgUser } from "../../support/updates.js";

let nextUpdateId = 700_000;

function updateId(): number {
  nextUpdateId += 1;
  return nextUpdateId;
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

function channelChat(chatId: number): Chat {
  return { id: chatId, type: "channel", title: `Channel ${chatId}` } as Chat;
}

function person(userId: number, isBot = false): User {
  return isBot
    ? { id: userId, is_bot: true, first_name: `Bot ${userId}` }
    : tgUser({ id: userId, languageCode: "en" });
}

export function chatJoinRequest(input: {
  chatId: number;
  userId: number;
  userChatId: number;
  date?: number;
  inviteLinkName?: string;
}): Update {
  const from = person(input.userId);
  return {
    update_id: updateId(),
    chat_join_request: {
      chat: channelChat(input.chatId),
      from,
      user_chat_id: input.userChatId,
      date: input.date ?? now(),
      ...(input.inviteLinkName
        ? {
            invite_link: {
              invite_link: `https://t.me/+fixture${input.userId}`,
              creator: from,
              creates_join_request: true,
              is_primary: false,
              is_revoked: false,
              name: input.inviteLinkName,
            },
          }
        : {}),
    },
  } as unknown as Update;
}

export function chatMemberUpdate(input: {
  chatId: number;
  userId: number;
  from: string;
  to: string;
  isBot?: boolean;
  inviteLinkName?: string;
}): Update {
  const user = person(input.userId, input.isBot ?? false);
  return {
    update_id: updateId(),
    chat_member: {
      chat: channelChat(input.chatId),
      from: person(9_000_000_001),
      date: now(),
      old_chat_member: { status: input.from, user },
      new_chat_member: { status: input.to, user },
      ...(input.inviteLinkName
        ? {
            invite_link: {
              invite_link: `https://t.me/+member${input.userId}`,
              creator: person(9_000_000_001),
              creates_join_request: true,
              is_primary: false,
              is_revoked: false,
              name: input.inviteLinkName,
            },
          }
        : {}),
    },
  } as unknown as Update;
}

export function privateMyChatMember(input: { userId: number; to: "kicked" | "member" }): Update {
  const bot = person(1, true);
  const user = person(input.userId);
  return {
    update_id: updateId(),
    my_chat_member: {
      chat: { id: input.userId, type: "private", first_name: user.first_name },
      from: user,
      date: now(),
      old_chat_member: { status: input.to === "kicked" ? "member" : "kicked", user: bot },
      new_chat_member: { status: input.to, user: bot },
    },
  } as unknown as Update;
}

export function startCommand(userId: number, payload: string): Update {
  return privateText(person(userId), `/start ${payload}`);
}
