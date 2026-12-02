import type { Job } from "bullmq";
import type { Redis } from "ioredis";

import type { Database } from "../../../infrastructure/db/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import type { Clock } from "../../../shared/index.js";
import type { BotApiProvider, ChannelsApi } from "../../channels/index.js";
import { subscriberRepository } from "../repositories/subscriber-repository.js";
import {
  approveJoinRequest,
  notifyRightsWarningOnce,
  type AudienceNotifier,
} from "../services/join-request-service.js";

export interface ApproveJobData {
  readonly subscriberId: string;
}

export interface ApproveJobDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly channels: Pick<ChannelsApi, "getChannel" | "requireRights">;
  readonly notifier: AudienceNotifier;
  readonly botApi: BotApiProvider;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export function createApproveJobHandler(deps: ApproveJobDeps) {
  const baseLog = deps.logger.child({ component: "approve-job" });

  return async function approveJob(job: Job): Promise<void> {
    const data = job.data as ApproveJobData;
    const subscriber = await subscriberRepository.getById(deps.db, data.subscriberId);
    if (!subscriber) {
      baseLog.info({ subscriberId: data.subscriberId }, "approve skipped: subscriber missing");
      return;
    }
    const log = childLogger(baseLog, {
      tenantId: subscriber.tenantId,
      channelId: subscriber.channelId,
      subscriberId: subscriber.id,
    });
    if (subscriber.status === "member" || subscriber.status === "left") {
      log.debug({ status: subscriber.status }, "approve skipped");
      return;
    }
    const channel = await deps.channels.getChannel(
      { tenantId: subscriber.tenantId },
      subscriber.channelId,
    );
    if (!channel || !channel.isActive) {
      log.info("approve skipped: channel unavailable");
      return;
    }
    const logger = childLogger(log, { botId: channel.botId });

    const rights = await deps.channels.requireRights(
      { tenantId: subscriber.tenantId },
      channel.id,
      ["invite"],
    );
    if (!rights.ok) {
      logger.warn("approve failed: rights");
      await notifyRightsWarningOnce(deps, channel);
      return;
    }

    const outcome = await approveJoinRequest(deps, channel, subscriber);
    if (outcome === "approved") {
      logger.info({ delayMs: job.opts.delay ?? 0 }, "join request approved");
      return;
    }
    if (outcome === "already_processed") {
      logger.debug("join request already processed");
      return;
    }
    if (outcome === "rights_missing") {
      logger.warn("approve failed: rights");
      await notifyRightsWarningOnce(deps, channel);
      return;
    }
    logger.warn("approve skipped: bot unavailable");
  };
}
