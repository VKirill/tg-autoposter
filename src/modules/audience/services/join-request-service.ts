import type { Queue } from "bullmq";
import { GrammyError, HttpError } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  createBotRateLimiter,
  jobIdFor,
  scheduleJob,
  type BotRateLimiter,
} from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { BotApiProvider, ChannelView, ChannelsApi } from "../../channels/index.js";
import type { PostContentJson, PostsApi } from "../../posts/index.js";
import { planJoinActions } from "../models/join-flow.js";
import { joinSettingsRepository } from "../repositories/join-settings-repository.js";
import { subscriberRepository } from "../repositories/subscriber-repository.js";
import { welcomeMessageRepository } from "../repositories/welcome-message-repository.js";
import type { JoinSettingsRow, SubscriberRow, WelcomeMessageRow } from "../schema.js";
import type { SubscriberService } from "./subscriber-service.js";

export const WELCOME_JOB = "welcome";
export const APPROVE_JOB = "approve";
const RIGHTS_WARN_TTL_SECONDS = 86_400;
const INLINE_RETRY_DELAY_MS = 1_000;

export interface AudienceNotifier {
  notifyChannelManagers(
    tenantId: string,
    channelId: string,
    messageKey: string,
    params?: Record<string, string | number>,
  ): Promise<void>;
}

export interface JoinRequestInput {
  readonly botId: string;
  readonly telegramChatId: number;
  readonly fromUserId: number;
  readonly userChatId: number;
  readonly languageCode: string | null;
  readonly inviteLinkName: string | null;
  readonly date: Date;
}

export interface JoinRequestService {
  handleJoinRequest(input: JoinRequestInput): Promise<void>;
}

export interface JoinRequestServiceDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly audienceQueue: Queue;
  readonly channels: Pick<ChannelsApi, "getChannelByChat" | "getChannel" | "requireRights">;
  readonly posts: Pick<PostsApi, "contentToSendPlan" | "executeSendPlan">;
  readonly subscribers: SubscriberService;
  readonly notifier: AudienceNotifier;
  readonly botApi: BotApiProvider;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
  readonly rateLimiter?: BotRateLimiter;
}

export type WelcomeErrorClass = "blocked" | "unavailable" | "failed" | "retry";

function errorCause(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined ? error.cause : error;
}

/** Classifies a failed welcome send without exposing the request payload. */
export function classifyWelcomeError(error: unknown): WelcomeErrorClass {
  const cause = errorCause(error);
  if (cause instanceof GrammyError) {
    if (cause.error_code === 403) return "blocked";
    if (
      cause.error_code === 400 &&
      /chat not found|user not found|PEER_ID_INVALID|user is deactivated/i.test(cause.description)
    ) {
      return "unavailable";
    }
    if (cause.error_code >= 500) return "retry";
    return "failed";
  }
  if (cause instanceof HttpError) return "retry";
  return "failed";
}

export function isJoinRightsError(error: unknown): boolean {
  const cause = errorCause(error);
  return (
    cause instanceof GrammyError &&
    (cause.error_code === 400 || cause.error_code === 403) &&
    /not enough rights|CHAT_ADMIN_REQUIRED/i.test(cause.description)
  );
}

export function isAlreadyParticipant(error: unknown): boolean {
  const cause = errorCause(error);
  return cause instanceof GrammyError && /USER_ALREADY_PARTICIPANT/i.test(cause.description);
}

export function isJoinRequestMissing(error: unknown): boolean {
  const cause = errorCause(error);
  return cause instanceof GrammyError && /HIDE_REQUESTER_MISSING/i.test(cause.description);
}

/** Sends one localized rights warning per channel per day. */
export async function notifyRightsWarningOnce(
  deps: Pick<JoinRequestServiceDeps, "redis" | "notifier">,
  channel: ChannelView,
): Promise<void> {
  const key = `audience:rights-warned:${channel.id}`;
  if ((await deps.redis.set(key, "1", "EX", RIGHTS_WARN_TTL_SECONDS, "NX")) !== "OK") return;
  await deps.notifier.notifyChannelManagers(
    channel.tenantId,
    channel.id,
    "audience-rights-warning",
    {
      title: channel.title,
    },
  );
}

function defaultSettings(channel: ChannelView): JoinSettingsRow {
  return {
    channelId: channel.id,
    tenantId: channel.tenantId,
    autoApprove: false,
    approveDelaySeconds: 0,
    welcomeEnabled: false,
    startButtonEnabled: true,
    updatedAt: new Date(0),
  };
}

export interface SendWelcomeInput {
  readonly botId: string;
  readonly chatId: number;
  readonly channelNumber: number;
  readonly position: number;
  readonly startButtonEnabled: boolean;
  readonly languageCode: string | null;
  readonly content: PostContentJson;
}

/** Sends welcome content; the dynamic first-message button is added just before the send plan. */
export async function sendWelcomeMessage(
  deps: Pick<JoinRequestServiceDeps, "botApi" | "posts" | "i18n">,
  input: SendWelcomeInput,
): Promise<void> {
  const handle = await deps.botApi(input.botId);
  if (!handle) throw new Error("bot unavailable");
  let content = input.content;
  if (input.position === 1 && input.startButtonEnabled) {
    const locale = deps.i18n.negotiate(input.languageCode ?? undefined);
    content = {
      ...content,
      buttons: [
        ...content.buttons.map((row) => [...row]),
        [
          {
            text: deps.i18n.t(locale, "audience-welcome-open-bot"),
            url: `https://t.me/${handle.username}?start=sub_${input.channelNumber}`,
          },
        ],
      ],
    };
  }
  await deps.posts.executeSendPlan(
    handle.api,
    input.chatId,
    deps.posts.contentToSendPlan(content, {}),
  );
}

export type ApproveJoinOutcome =
  "approved" | "already_processed" | "rights_missing" | "bot_unavailable";

/** Approves one request and records the member row for the outcomes Telegram confirms. */
export async function approveJoinRequest(
  deps: Pick<JoinRequestServiceDeps, "db" | "botApi" | "clock">,
  channel: ChannelView,
  subscriber: SubscriberRow,
): Promise<ApproveJoinOutcome> {
  const handle = await deps.botApi(channel.botId);
  if (!handle) return "bot_unavailable";
  const clock = deps.clock ?? systemClock;
  try {
    await handle.api.approveChatJoinRequest(channel.telegramChatId, subscriber.telegramUserId);
  } catch (error) {
    if (isAlreadyParticipant(error)) {
      // Confirmed by Telegram: the user is in the chat already.
    } else if (isJoinRequestMissing(error)) {
      return "already_processed";
    } else if (isJoinRightsError(error)) {
      return "rights_missing";
    } else {
      throw error;
    }
  }
  await subscriberRepository.markMember(deps.db, {
    tenantId: subscriber.tenantId,
    channelId: subscriber.channelId,
    telegramUserId: subscriber.telegramUserId,
    joinedAt: clock.now(),
    userChatId: subscriber.userChatId,
    inviteLinkName: subscriber.inviteLinkName,
    languageCode: subscriber.languageCode,
  });
  return "approved";
}

export function createJoinRequestService(deps: JoinRequestServiceDeps): JoinRequestService {
  const log = deps.logger.child({ component: "join-request-service" });
  const rateLimiter =
    deps.rateLimiter ??
    createBotRateLimiter({ redis: deps.redis, botRatePerSecond: 25, logger: deps.logger });

  async function scheduleWelcome(
    logger: Logger,
    subscriberId: string,
    position: number,
    delayMs: number,
  ): Promise<void> {
    const jobId = jobIdFor("welcome", `${subscriberId}-${position}`);
    await scheduleJob(
      deps.audienceQueue,
      WELCOME_JOB,
      { subscriberId, position },
      { jobId, delayMs, attempts: 2 },
    );
    logger.debug({ jobId, position, delayMs }, "welcome job scheduled");
  }

  async function scheduleApprove(
    logger: Logger,
    channel: ChannelView,
    subscriber: SubscriberRow,
    delayMs: number,
  ): Promise<void> {
    const jobId = jobIdFor("approve", `${channel.id}-${subscriber.telegramUserId}`);
    await scheduleJob(
      deps.audienceQueue,
      APPROVE_JOB,
      { subscriberId: subscriber.id },
      { jobId, delayMs, attempts: 3 },
    );
    logger.debug({ jobId, delayMs }, "approve job scheduled");
  }

  return {
    async handleJoinRequest(input) {
      const channel = await deps.channels.getChannelByChat(input.botId, input.telegramChatId);
      if (!channel || !channel.isActive) {
        log.debug(
          { botId: input.botId, chatId: input.telegramChatId },
          "join request ignored: channel not connected",
        );
        return;
      }

      const subscriber = await deps.subscribers.recordJoinRequest({
        tenantId: channel.tenantId,
        channelId: channel.id,
        telegramUserId: input.fromUserId,
        userChatId: input.userChatId,
        inviteLinkName: input.inviteLinkName,
        languageCode: input.languageCode,
        requestedAt: input.date,
      });
      const logger = childLogger(log, {
        tenantId: channel.tenantId,
        botId: channel.botId,
        channelId: channel.id,
        subscriberId: subscriber.id,
      });

      const [settingsRow, welcomes] = await Promise.all([
        joinSettingsRepository.get(deps.db, channel.tenantId, channel.id),
        welcomeMessageRepository.list(deps.db, channel.tenantId, channel.id),
      ]);
      const settings = settingsRow ?? defaultSettings(channel);
      const plan = planJoinActions({
        autoApprove: settings.autoApprove,
        approveDelaySeconds: settings.approveDelaySeconds,
        welcomeEnabled: settings.welcomeEnabled,
        welcomes: welcomes.map((welcome) => ({
          position: welcome.position,
          delaySeconds: welcome.delaySeconds,
        })),
      });
      logger.debug(
        {
          inline: plan.inlineWelcomePosition !== null,
          welcomeJobs: plan.welcomeJobs.length,
          approveMode: plan.approve.mode,
        },
        "join plan",
      );

      let stopWelcomes = false;
      if (plan.inlineWelcomePosition !== null) {
        const welcome = welcomes.find((row) => row.position === plan.inlineWelcomePosition);
        if (welcome) {
          const decision = await rateLimiter.acquire(channel.botId, input.userChatId, "private");
          if (!decision.ok) {
            await scheduleWelcome(logger, subscriber.id, welcome.position, decision.waitMs);
          } else {
            try {
              await sendWelcomeMessage(deps, {
                botId: channel.botId,
                chatId: input.userChatId,
                channelNumber: channel.number,
                position: welcome.position,
                startButtonEnabled: settings.startButtonEnabled,
                languageCode: input.languageCode,
                content: welcome.content,
              });
              await deps.subscribers.markReachableInChannel(
                channel.tenantId,
                channel.id,
                input.fromUserId,
              );
              logger.info({ position: welcome.position }, "welcome sent");
            } catch (error) {
              const failure = classifyWelcomeError(error);
              if (failure === "blocked") {
                await deps.subscribers.markBlockedByUser(
                  channel.tenantId,
                  channel.botId,
                  input.fromUserId,
                  true,
                );
                logger.warn({ position: welcome.position }, "welcome failed: blocked");
                stopWelcomes = true;
              } else if (failure === "unavailable") {
                logger.info({ position: welcome.position }, "welcome skipped: chat unavailable");
                stopWelcomes = true;
              } else if (failure === "retry") {
                await scheduleWelcome(
                  logger,
                  subscriber.id,
                  welcome.position,
                  INLINE_RETRY_DELAY_MS,
                );
              } else {
                logger.warn(
                  { position: welcome.position, errorCode: errorCodeOf(error) },
                  "welcome failed",
                );
              }
            }
          }
        }
      }

      if (!stopWelcomes) {
        for (const welcomeJob of plan.welcomeJobs) {
          await scheduleWelcome(logger, subscriber.id, welcomeJob.position, welcomeJob.delayMs);
        }
      }

      if (plan.approve.mode === "inline") {
        const outcome = await approveJoinRequest(deps, channel, subscriber);
        if (outcome === "approved") {
          logger.info({ delayMs: 0 }, "join request approved");
        } else if (outcome === "already_processed") {
          logger.debug("join request already processed");
        } else if (outcome === "rights_missing") {
          logger.warn("approve failed: rights");
          await notifyRightsWarningOnce(deps, channel);
        }
        return;
      }
      if (plan.approve.mode === "delayed") {
        await scheduleApprove(logger, channel, subscriber, plan.approve.delayMs);
      }
    },
  };
}

function errorCodeOf(error: unknown): number | undefined {
  const cause = errorCause(error);
  return cause instanceof GrammyError ? cause.error_code : undefined;
}

export type { JoinSettingsRow, WelcomeMessageRow };
