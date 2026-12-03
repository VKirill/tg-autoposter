import { GrammyError } from "grammy";
import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotRateLimiter, RateLimitChatType } from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import {
  CHANNEL_ACTIONS,
  missingActions,
  type BotApiProvider,
  type ChannelView,
  type ChannelsApi,
  type TenantDirectory,
} from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import { reportSubscriptionsRepository } from "../repositories/report-subscriptions-repository.js";
import { snapshotsRepository } from "../repositories/snapshots-repository.js";

export const DAILY_SUMMARY_KIND = "daily_summary";
export const DAILY_SUMMARY_JOB = "daily-summary";
export const DAILY_SUMMARY_USER_JOB = "daily-summary-user";

export interface DailySummaryServiceDeps {
  readonly db: Database;
  readonly channels: Pick<
    ChannelsApi,
    "listActiveChannelsPage" | "getChannel" | "getEffectiveRole" | "refreshRights"
  >;
  readonly posts: Pick<PostsApi, "listPostsInRange">;
  readonly directory: Pick<TenantDirectory, "listTenantAdminIds" | "getUserLocale">;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly defaultTimezone: string;
  readonly clock?: Clock;
}

export type DailySummaryResult = "sent" | "skipped" | "disabled";

const PAGE_SIZE = 500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function signed(value: number | null): string {
  if (value === null) return "—";
  if (value < 0) return `−${Math.abs(value)}`;
  return `+${value}`;
}

function dateRange(day: DateTime): { from: Date; to: Date } {
  return {
    from: day.startOf("day").toJSDate(),
    to: day.plus({ days: 1 }).startOf("day").toJSDate(),
  };
}

/** Builds and sends the opt-in morning summary of every visible channel. */
export function createDailySummaryService(deps: DailySummaryServiceDeps) {
  const log = deps.logger.child({ component: "daily-summary" });
  const clock = deps.clock ?? systemClock;

  async function acquire(
    botId: string,
    chatId: number,
    chatType: RateLimitChatType,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const decision = await deps.rateLimiter.acquire(botId, chatId, chatType);
      if (decision.ok) return;
      await sleep(Math.min(decision.waitMs, 1500));
    }
    throw new Error("telegram rate limit unavailable");
  }

  async function visibleChannels(tenantId: string, userId: number): Promise<ChannelView[]> {
    const admins = await deps.directory.listTenantAdminIds(tenantId);
    const result: ChannelView[] = [];
    let afterId: string | null = null;
    for (;;) {
      const page = await deps.channels.listActiveChannelsPage(afterId, PAGE_SIZE);
      for (const row of page) {
        if (row.tenantId !== tenantId) continue;
        const channel = await deps.channels.getChannel({ tenantId }, row.id);
        if (!channel?.isActive) continue;
        if (admins.includes(userId)) {
          result.push(channel);
          continue;
        }
        const access = await deps.channels.getEffectiveRole(
          { tenantId, botId: channel.botId, actorTelegramId: userId, role: "author" },
          channel.id,
        );
        if (access?.permissions.has("view_stats")) result.push(channel);
      }
      const last = page.at(-1);
      if (!last || page.length < PAGE_SIZE) break;
      afterId = last.id;
    }
    return result;
  }

  async function channelLine(channel: ChannelView, tenantId: string) {
    const now = DateTime.fromJSDate(clock.now(), { zone: "utc" }).setZone(channel.timezone);
    const today = now.toISODate() as string;
    let current = await snapshotsRepository.latestOnOrBefore(deps.db, tenantId, channel.id, today);
    const handle = await deps.getBotApi(channel.botId);
    if (handle) {
      try {
        await acquire(channel.botId, channel.telegramChatId, "channel");
        const count = await handle.api.getChatMemberCount(channel.telegramChatId);
        current = await snapshotsRepository.upsert(deps.db, {
          tenantId,
          channelId: channel.id,
          date: today,
          membersCount: count,
          capturedAt: clock.now(),
        });
      } catch {
        log.warn({ channelId: channel.id }, "member count fallback to snapshot");
      }
    } else {
      log.warn({ channelId: channel.id }, "member count fallback to snapshot");
    }

    const [before, published, scheduled] = await Promise.all([
      snapshotsRepository.latestBefore(deps.db, tenantId, channel.id, today),
      deps.posts.listPostsInRange(tenantId, {
        channelIds: [channel.id],
        ...dateRange(now.minus({ days: 1 })),
        statuses: ["published", "deleted"],
      }),
      deps.posts.listPostsInRange(tenantId, {
        channelIds: [channel.id],
        ...dateRange(now),
        statuses: ["scheduled"],
      }),
    ]);

    let rightsChannel = channel;
    try {
      rightsChannel = (await deps.channels.refreshRights(channel.id, tenantId)) ?? channel;
    } catch {
      // Cached rights are enough for the informational summary.
    }
    const missing = missingActions(rightsChannel.kind, rightsChannel.rights, CHANNEL_ACTIONS);
    const members = current?.membersCount ?? null;
    const delta = members !== null && before ? members - before.membersCount : null;
    return {
      botId: channel.botId,
      line: {
        title: channel.title,
        members: members === null ? "—" : String(members),
        delta: signed(delta),
        published: published.length,
        scheduled: scheduled.length,
        missing,
      },
    };
  }

  return {
    async sendForSubscription(subscriptionId: string): Promise<DailySummaryResult> {
      const subscription = await reportSubscriptionsRepository.byIdForJob(deps.db, subscriptionId);
      if (!subscription || !subscription.enabled || subscription.kind !== DAILY_SUMMARY_KIND) {
        return "skipped";
      }
      const channels = await visibleChannels(subscription.tenantId, subscription.telegramUserId);
      if (channels.length === 0) return "skipped";
      const lines = await Promise.all(
        channels.map((channel) => channelLine(channel, subscription.tenantId)),
      );
      const byBot = new Map<string, typeof lines>();
      for (const line of lines) {
        byBot.set(line.botId, [...(byBot.get(line.botId) ?? []), line]);
      }
      const locale = await deps.directory.getUserLocale(subscription.telegramUserId);
      const date = DateTime.fromJSDate(clock.now(), { zone: "utc" })
        .setZone(deps.defaultTimezone)
        .toFormat("dd.MM.yyyy");
      let sentChannels = 0;
      for (const [botId, botLines] of byBot) {
        const handle = await deps.getBotApi(botId);
        if (!handle) continue;
        const rendered = botLines.map(({ line }) =>
          deps.i18n.t(locale, "analytics-summary-line", {
            title: line.title,
            members: line.members,
            delta: line.delta,
            published: line.published,
            scheduled: line.scheduled,
            rights:
              line.missing.length === 0
                ? deps.i18n.t(locale, "analytics-rights-ok")
                : deps.i18n.t(locale, "analytics-rights-missing", {
                    actions: line.missing
                      .map((action) => deps.i18n.t(locale, `channels-action-${action}`))
                      .join(", "),
                  }),
          }),
        );
        try {
          await acquire(botId, subscription.telegramUserId, "private");
          await handle.api.sendMessage(
            subscription.telegramUserId,
            deps.i18n.t(locale, "analytics-daily-summary", {
              date,
              channels: rendered.join("\n"),
            }),
          );
          sentChannels += botLines.length;
        } catch (error) {
          if (error instanceof GrammyError && error.error_code === 403) {
            await reportSubscriptionsRepository.disable(
              deps.db,
              subscription.tenantId,
              subscription.id,
            );
            log.warn({ subscriptionId }, "daily summary disabled: bot blocked");
            return "disabled";
          }
          throw error;
        }
      }
      if (sentChannels === 0) return "skipped";
      log.info({ subscriptionId, channels: sentChannels }, "daily summary sent");
      return "sent";
    },
  };
}
