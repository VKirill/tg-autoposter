import { Api, Composer, Context } from "grammy";
import type { Message, Update } from "grammy/types";
import { describe, expect, it, vi } from "vitest";

import { createLogger } from "../../../infrastructure/logger/index.js";
import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { TopicService } from "../services/topic-service.js";
import { registerForumTopics, topicFromMessage } from "./forum-topics.js";

const ME = { id: 1, is_bot: true, first_name: "Bot", username: "bot" } as ConstructorParameters<
  typeof Context
>[2];
const FORUM = { id: -1001, type: "supergroup", title: "Forum", is_forum: true } as const;
const GROUP = { id: -1002, type: "supergroup", title: "Group" } as const;

function message(fields: Partial<Message>, chat: Message["chat"] = FORUM): Message {
  return { message_id: 10, date: 0, chat, ...fields } as Message;
}

async function run(msg: Message) {
  const learnTopic = vi.fn(() => Promise.resolve(true));
  const topics = { learnTopic } as unknown as TopicService;
  const composer = new Composer<BotContext>();
  registerForumTopics(composer, { topics });
  const ctx = new Context(
    { update_id: 1, message: msg } as Update,
    new Api("1:x"),
    ME,
  ) as BotContext;
  Object.assign(ctx, {
    botRecord: { id: "bot-uuid" },
    log: createLogger({ level: "silent", version: "test" }),
  });
  const next = vi.fn(() => Promise.resolve());
  await composer.middleware()(ctx, next);
  return { learnTopic, next };
}

describe("forum topics", () => {
  it("stores the name of a created topic", async () => {
    const { learnTopic, next } = await run(
      message({
        message_thread_id: 77,
        forum_topic_created: { name: "News", icon_color: 0 },
      }),
    );
    expect(learnTopic).toHaveBeenCalledWith({
      botId: "bot-uuid",
      telegramChatId: FORUM.id,
      threadId: 77,
      name: "News",
    });
    expect(next).toHaveBeenCalledOnce();
  });

  it("renames on forum_topic_edited", () => {
    expect(
      topicFromMessage(message({ message_thread_id: 5, forum_topic_edited: { name: "Renamed" } })),
    ).toEqual({ threadId: 5, name: "Renamed" });
    expect(
      topicFromMessage(
        message({ message_thread_id: 5, forum_topic_edited: { icon_custom_emoji_id: "x" } }),
      ),
    ).toEqual({ threadId: 5, name: null });
  });

  it("takes the name from a topic message reply when present", async () => {
    const reply = message({
      message_thread_id: 9,
      forum_topic_created: { name: "Ideas", icon_color: 1 },
    });
    const { learnTopic } = await run(
      message({ message_thread_id: 9, is_topic_message: true, reply_to_message: reply as never }),
    );
    expect(learnTopic.mock.calls[0]).toEqual([
      { botId: "bot-uuid", telegramChatId: FORUM.id, threadId: 9, name: "Ideas" },
    ]);
    expect(topicFromMessage(message({ message_thread_id: 9, is_topic_message: true }))).toEqual({
      threadId: 9,
      name: null,
    });
  });

  it("ignores non-forum chats and plain messages but still calls next", async () => {
    const plain = await run(message({ text: "hi" }));
    const group = await run(
      message({ message_thread_id: 3, forum_topic_created: { name: "X", icon_color: 0 } }, GROUP),
    );
    expect(plain.learnTopic).not.toHaveBeenCalled();
    expect(group.learnTopic).not.toHaveBeenCalled();
    expect(plain.next).toHaveBeenCalledOnce();
    expect(group.next).toHaveBeenCalledOnce();
  });
});
