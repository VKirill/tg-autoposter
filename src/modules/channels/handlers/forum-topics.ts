import type { Composer } from "grammy";
import type { Message } from "grammy/types";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { TopicService } from "../services/topic-service.js";

/** Thread id and, when the update carries it, the topic name. */
export function topicFromMessage(
  message: Message,
): { threadId: number; name: string | null } | null {
  const threadId = message.message_thread_id;
  if (threadId === undefined) return null;
  if (message.forum_topic_created) {
    return { threadId, name: message.forum_topic_created.name };
  }
  if (message.forum_topic_edited) {
    return { threadId, name: message.forum_topic_edited.name ?? null };
  }
  if (!message.is_topic_message) return null;
  return { threadId, name: message.reply_to_message?.forum_topic_created?.name ?? null };
}

/** Learns forum topics from group messages; always passes the update on. */
export function registerForumTopics(
  composer: Composer<BotContext>,
  deps: { readonly topics: TopicService },
): void {
  composer.on("message", async (ctx, next) => {
    const chat = ctx.chat;
    if (chat.type === "supergroup" && chat.is_forum === true) {
      const topic = topicFromMessage(ctx.message);
      if (topic) {
        try {
          await deps.topics.learnTopic({
            botId: ctx.botRecord.id,
            telegramChatId: chat.id,
            threadId: topic.threadId,
            name: topic.name,
          });
        } catch (error) {
          ctx.log.warn({ err: error, threadId: topic.threadId }, "forum topic not stored");
        }
      }
    }
    await next();
  });
}
