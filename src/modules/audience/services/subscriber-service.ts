import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { Clock, TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import {
  subscriberRepository,
  type MarkLeftInput,
  type MarkMemberInput,
  type SubscriberStatusCounts,
  type UpsertRequestedInput,
} from "../repositories/subscriber-repository.js";
import type { SubscriberRow } from "../schema.js";

export interface SubscriberService {
  recordJoinRequest(input: UpsertRequestedInput): Promise<SubscriberRow>;
  recordMemberJoined(input: MarkMemberInput): Promise<SubscriberRow>;
  recordMemberLeft(input: MarkLeftInput): Promise<SubscriberRow>;
  markReachableFromStart(tenantId: string, botId: string, telegramUserId: number): Promise<number>;
  markBlockedByUser(
    tenantId: string,
    botId: string,
    telegramUserId: number,
    blocked: boolean,
  ): Promise<number>;
  markReachableInChannel(
    tenantId: string,
    channelId: string,
    telegramUserId: number,
  ): Promise<number>;
  stats(
    tenant: Pick<TenantContext, "tenantId">,
    channelId: string,
  ): Promise<SubscriberStatusCounts>;
}

export interface SubscriberServiceDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "listChannels">;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export function createSubscriberService(deps: SubscriberServiceDeps): SubscriberService {
  const log = deps.logger.child({ component: "subscriber-service" });

  async function botChannelIds(tenantId: string, botId: string): Promise<string[]> {
    const systemTenant: TenantContext = {
      tenantId,
      botId,
      actorTelegramId: 0,
      role: "owner",
    };
    const channels = await deps.channels.listChannels(systemTenant, { activeOnly: false });
    return channels.map((channel) => channel.id);
  }

  return {
    async recordJoinRequest(input) {
      const subscriber = await subscriberRepository.upsertRequested(deps.db, input);
      log.info(
        {
          tenantId: input.tenantId,
          channelId: input.channelId,
          subscriberId: subscriber.id,
        },
        "join request received",
      );
      return subscriber;
    },

    async recordMemberJoined(input) {
      const subscriber = await subscriberRepository.markMember(deps.db, input);
      log.info(
        {
          tenantId: input.tenantId,
          channelId: input.channelId,
          subscriberId: subscriber.id,
        },
        "subscriber joined",
      );
      return subscriber;
    },

    async recordMemberLeft(input) {
      const subscriber = await subscriberRepository.markLeft(deps.db, input);
      log.info(
        {
          tenantId: input.tenantId,
          channelId: input.channelId,
          subscriberId: subscriber.id,
        },
        "subscriber left",
      );
      return subscriber;
    },

    async markReachableFromStart(tenantId, botId, telegramUserId) {
      const channelIds = await botChannelIds(tenantId, botId);
      const count = await subscriberRepository.markReachable(
        deps.db,
        tenantId,
        channelIds,
        telegramUserId,
      );
      if (count > 0) {
        log.info({ tenantId, botId, count }, "subscriber reachable");
      }
      return count;
    },

    async markBlockedByUser(tenantId, botId, telegramUserId, blocked) {
      const channelIds = await botChannelIds(tenantId, botId);
      return subscriberRepository.markBlocked(
        deps.db,
        tenantId,
        channelIds,
        telegramUserId,
        blocked,
      );
    },

    async markReachableInChannel(tenantId, channelId, telegramUserId) {
      const count = await subscriberRepository.markReachable(
        deps.db,
        tenantId,
        [channelId],
        telegramUserId,
      );
      if (count > 0) {
        log.info({ tenantId, channelId }, "subscriber reachable");
      }
      return count;
    },

    stats(tenant, channelId) {
      return subscriberRepository.countByStatus(deps.db, tenant.tenantId, channelId);
    },
  };
}
