import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { TenantContext } from "../../../shared/index.js";
import { channelRepository } from "../repositories/channel-repository.js";
import { topicRepository } from "../repositories/topic-repository.js";

export interface TopicView {
  readonly threadId: number;
  /** Null until a topic creation or rename message is seen. */
  readonly name: string | null;
}

export interface TopicService {
  /**
   * Stores a topic seen in a forum connected to `botId`; ignores other chats.
   * Returns whether the topic was stored.
   */
  learnTopic(input: {
    readonly botId: string;
    readonly telegramChatId: number;
    readonly threadId: number;
    readonly name: string | null;
  }): Promise<boolean>;
  listTopics(tenant: Pick<TenantContext, "tenantId">, channelId: string): Promise<TopicView[]>;
  removeTopic(
    tenant: Pick<TenantContext, "tenantId">,
    channelId: string,
    threadId: number,
  ): Promise<void>;
}

/**
 * Forum topics learned from updates: the Bot API has no method that lists them.
 * Topic names are never logged.
 */
export function createTopicService(deps: {
  readonly db: Database;
  readonly logger: Logger;
}): TopicService {
  const { db } = deps;
  const log = deps.logger.child({ component: "topics" });
  return {
    async learnTopic(input) {
      const channel = await channelRepository.findByChat(db, input.botId, input.telegramChatId);
      if (!channel || channel.kind !== "forum") return false;
      await topicRepository.upsertTopic(db, {
        tenantId: channel.tenantId,
        channelId: channel.id,
        threadId: input.threadId,
        name: input.name,
      });
      log.info(
        { channelId: channel.id, threadId: input.threadId, named: input.name !== null },
        "forum topic learned",
      );
      return true;
    },

    async listTopics(tenant, channelId) {
      const rows = await topicRepository.listTopics(db, tenant.tenantId, channelId);
      return rows.map((row) => ({ threadId: row.threadId, name: row.name }));
    },

    async removeTopic(tenant, channelId, threadId) {
      const removed = await topicRepository.removeTopic(db, tenant.tenantId, channelId, threadId);
      log.info({ tenantId: tenant.tenantId, channelId, threadId, removed }, "forum topic removed");
    },
  };
}
