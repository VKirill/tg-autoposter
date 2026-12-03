import type { Chat, Message, Update, User } from "grammy/types";

/** Builders for Telegram updates in tests. `update_id` grows from 100_000. */
let nextUpdateId = 100_000;
let nextMessageId = 1;

function updateId(): number {
  nextUpdateId += 1;
  return nextUpdateId;
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

export function tgUser(input: {
  id: number;
  firstName?: string;
  username?: string;
  languageCode?: string;
}): User {
  return {
    id: input.id,
    is_bot: false,
    first_name: input.firstName ?? `User ${input.id}`,
    ...(input.username ? { username: input.username } : {}),
    ...(input.languageCode ? { language_code: input.languageCode } : {}),
  };
}

function privateChat(user: User): Chat.PrivateChat {
  return {
    id: user.id,
    type: "private",
    first_name: user.first_name,
    ...(user.username ? { username: user.username } : {}),
  };
}

/** A private text message; adds a `bot_command` entity when the text starts with "/". */
export function privateText(from: User, text: string): Update {
  nextMessageId += 1;
  const command = text.startsWith("/") ? (text.split(/\s/)[0] ?? text) : undefined;
  const message = {
    message_id: nextMessageId,
    date: now(),
    chat: privateChat(from),
    from,
    text,
    ...(command ? { entities: [{ type: "bot_command", offset: 0, length: command.length }] } : {}),
  } as Message.TextMessage;
  return { update_id: updateId(), message } as Update;
}

export function callbackQuery(
  from: User,
  data: string,
  message?: { chatId: number; messageId: number },
): Update {
  return {
    update_id: updateId(),
    callback_query: {
      id: `cbq-${updateId()}`,
      from,
      chat_instance: "test-instance",
      data,
      ...(message
        ? {
            message: {
              message_id: message.messageId,
              date: now(),
              chat:
                message.chatId > 0
                  ? privateChat({ ...from, id: message.chatId })
                  : ({
                      id: message.chatId,
                      type: "supergroup",
                      title: "Chat",
                    } as Chat.SupergroupChat),
              text: "menu",
            } as Message.TextMessage,
          }
        : {}),
    },
  } as Update;
}

/** `managed_bot` update: `user` created or changed the managed `bot`. */
export function managedBotUpdate(user: User, bot: User): Update {
  return { update_id: updateId(), managed_bot: { user, bot } } as unknown as Update;
}

export function myChatMember(input: {
  chat: Chat;
  from: User;
  oldStatus: string;
  newStatus: string;
  botUser: User;
}): Update {
  return {
    update_id: updateId(),
    my_chat_member: {
      chat: input.chat,
      from: input.from,
      date: now(),
      old_chat_member: { status: input.oldStatus, user: input.botUser },
      new_chat_member: { status: input.newStatus, user: input.botUser },
    },
  } as unknown as Update;
}

export function channelPost(chat: Chat, text: string): Update {
  nextMessageId += 1;
  return {
    update_id: updateId(),
    channel_post: { message_id: nextMessageId, date: now(), chat, text } as Message.TextMessage,
  } as Update;
}

export function chatJoinRequest(input: { chat: Chat; from: User; userChatId: number }): Update {
  return {
    update_id: updateId(),
    chat_join_request: {
      chat: input.chat,
      from: input.from,
      user_chat_id: input.userChatId,
      date: now(),
    },
  } as unknown as Update;
}
