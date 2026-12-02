import type { Job } from "bullmq";
import type { Queue } from "bullmq";
import { GrammyError } from "grammy";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  deferJob,
  jobIdFor,
  removeJob,
  type BotRateLimiter,
} from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { BotApiProvider, ChannelsApi } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import { isWithinWelcomeWindow } from "../models/join-flow.js";
import { joinSettingsRepository } from "../repositories/join-settings-repository.js";
import { subscriberRepository } from "../repositories/subscriber-repository.js";
import { welcomeMessageRepository } from "../repositories/welcome-message-repository.js";
import {
  classifyWelcomeError,
  sendWelcomeMessage,
  type JoinRequestServiceDeps,
} from "../services/join-request-service.js";
import type { SubscriberService } from "../services/subscriber-service.js";

export interface WelcomeJobData {
  readonly subscriberId: string;
  readonly position: number;
}

export interface WelcomeJobDeps {
  readonly db: Database;
  readonly audienceQueue: Queue;
  readonly channels: Pick<ChannelsApi, "getChannel">;
  readonly posts: Pick<PostsApi, "contentToSendPlan" | "executeSendPlan">;
  readonly subscribers: SubscriberService;
  readonly botApi: BotApiProvider;
  readonly i18n: I18n;
  readonly rateLimiter: BotRateLimiter;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function errorCodeOf(error: unknown): number | undefined {
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  return cause instanceof GrammyError ? cause.error_code : undefined;
}

async function cancelRemainingWelcomes(
  deps: Pick<WelcomeJobDeps, "db" | "audienceQueue">,
  tenantId: string,
  channelId: string,
  subscriberId: string,
  position: number,
): Promise<void> {
  const welcomes = await welcomeMessageRepository.list(deps.db, tenantId, channelId);
  for (const welcome of welcomes) {
    if (welcome.position <= position) continue;
    await removeJob(deps.audienceQueue, jobIdFor("welcome", `${subscriberId}-${welcome.position}`));
  }
}

export function createWelcomeJobHandler(deps: WelcomeJobDeps) {
  const baseLog = deps.logger.child({ component: "welcome-job" });
  const clock = deps.clock ?? systemClock;

  return async function welcomeJob(job: Job, token: string | undefined): Promise<void> {
    const data = job.data as WelcomeJobData;
    const subscriber = await subscriberRepository.getById(deps.db, data.subscriberId);
    if (!subscriber) {
      baseLog.info({ subscriberId: data.subscriberId }, "welcome skipped: subscriber missing");
      return;
    }
    const log = childLogger(baseLog, {
      tenantId: subscriber.tenantId,
      channelId: subscriber.channelId,
      subscriberId: subscriber.id,
    });
    const channel = await deps.channels.getChannel(
      { tenantId: subscriber.tenantId },
      subscriber.channelId,
    );
    if (!channel || !channel.isActive) {
      log.info("welcome skipped: channel unavailable");
      return;
    }
    const logger = childLogger(log, { botId: channel.botId });
    const welcome = await welcomeMessageRepository.getByPosition(
      deps.db,
      subscriber.tenantId,
      subscriber.channelId,
      data.position,
    );
    if (!welcome) {
      logger.info({ position: data.position }, "welcome skipped: deleted");
      return;
    }
    if (subscriber.status !== "requested" && !subscriber.reachable) {
      logger.info({ position: data.position, status: subscriber.status }, "welcome skipped");
      return;
    }

    const insideWindow =
      subscriber.requestedAt !== null && isWithinWelcomeWindow(subscriber.requestedAt, clock.now());
    if (!insideWindow && !subscriber.reachable) {
      logger.warn({ position: data.position }, "welcome skipped: window expired");
      return;
    }
    const targetChatId =
      insideWindow && subscriber.userChatId !== null
        ? subscriber.userChatId
        : subscriber.telegramUserId;

    const decision = await deps.rateLimiter.acquire(channel.botId, targetChatId, "private");
    if (!decision.ok) {
      await deferJob(job, token, decision.waitMs);
    }

    const settings = await joinSettingsRepository.get(
      deps.db,
      subscriber.tenantId,
      subscriber.channelId,
    );
    try {
      const sendDeps: Pick<JoinRequestServiceDeps, "botApi" | "posts" | "i18n"> = deps;
      await sendWelcomeMessage(sendDeps, {
        botId: channel.botId,
        chatId: targetChatId,
        channelNumber: channel.number,
        position: welcome.position,
        startButtonEnabled: settings?.startButtonEnabled ?? true,
        languageCode: subscriber.languageCode,
        content: welcome.content,
      });
    } catch (error) {
      const failure = classifyWelcomeError(error);
      if (failure === "blocked") {
        await deps.subscribers.markBlockedByUser(
          subscriber.tenantId,
          channel.botId,
          subscriber.telegramUserId,
          true,
        );
        logger.warn({ position: data.position }, "welcome failed: blocked");
        return;
      }
      if (failure === "unavailable") {
        logger.info({ position: data.position }, "welcome skipped: chat unavailable");
        await cancelRemainingWelcomes(
          deps,
          subscriber.tenantId,
          subscriber.channelId,
          subscriber.id,
          data.position,
        );
        return;
      }
      if (failure === "failed") {
        logger.warn({ position: data.position, errorCode: errorCodeOf(error) }, "welcome failed");
        return;
      }
      throw error;
    }

    await deps.subscribers.markReachableInChannel(
      subscriber.tenantId,
      subscriber.channelId,
      subscriber.telegramUserId,
    );
    logger.info({ position: data.position }, "welcome sent");
  };
}
