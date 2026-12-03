import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  DomainError,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import {
  buildMonthReport,
  type ChannelMonthReport,
  type PublishedPostSummary,
} from "../models/month-report.js";
import { adDealsRepository } from "../repositories/ad-deals-repository.js";
import { financeRepository } from "../repositories/finance-repository.js";
import { reportSubscriptionsRepository } from "../repositories/report-subscriptions-repository.js";
import { snapshotsRepository } from "../repositories/snapshots-repository.js";

export interface MonthKey {
  readonly year: number;
  readonly month: number;
}

export interface MonthRange {
  readonly key: MonthKey;
  readonly start: DateTime;
  readonly end: DateTime;
  readonly fromDate: string;
  readonly toDate: string;
}

export interface ChannelMonthReportValue {
  readonly channel: ChannelView;
  readonly month: MonthKey;
  readonly range: MonthRange;
  readonly report: ChannelMonthReport;
}

export interface ReportServiceDeps {
  readonly db: Database;
  readonly posts: Pick<PostsApi, "listPostsInRange">;
  readonly channels: Pick<ChannelsApi, "requirePermission" | "getChannel">;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export interface ReportService {
  currentMonth(channel: Pick<ChannelView, "timezone">): MonthKey;
  monthRange(channel: Pick<ChannelView, "timezone">, month: MonthKey): MonthRange;
  isMonthAllowed(channel: Pick<ChannelView, "timezone">, month: MonthKey): boolean;
  build(
    ctx: TenantContext,
    channelId: string,
    month: MonthKey,
  ): Promise<Result<ChannelMonthReportValue, DomainError>>;
  isDailySummaryEnabled(tenantId: string, userId: number): Promise<boolean>;
  setDailySummaryEnabled(tenantId: string, userId: number, enabled: boolean): Promise<void>;
}

const notFound = () => new DomainError("channel_not_found", "channels-error-not-found");

function monthStart(channel: Pick<ChannelView, "timezone">, month: MonthKey): DateTime {
  return DateTime.fromObject(
    { year: month.year, month: month.month, day: 1 },
    { zone: channel.timezone },
  ).startOf("month");
}

function keyOf(date: DateTime): MonthKey {
  return { year: date.year, month: date.month };
}

/** Monthly `/statistic` data: snapshots, posts, ad deals and finance sums. */
export function createReportService(deps: ReportServiceDeps): ReportService {
  const log = deps.logger.child({ component: "month-report" });
  const clock = deps.clock ?? systemClock;

  function range(channel: Pick<ChannelView, "timezone">, month: MonthKey): MonthRange {
    const start = monthStart(channel, month);
    const end = start.plus({ months: 1 });
    return {
      key: month,
      start,
      end,
      fromDate: start.toISODate() as string,
      toDate: end.toISODate() as string,
    };
  }

  return {
    async isDailySummaryEnabled(tenantId, userId) {
      const row = await reportSubscriptionsRepository.get(
        deps.db,
        tenantId,
        userId,
        "daily_summary",
      );
      return row?.enabled ?? false;
    },

    async setDailySummaryEnabled(tenantId, userId, enabled) {
      await reportSubscriptionsRepository.setEnabled(
        deps.db,
        tenantId,
        userId,
        "daily_summary",
        enabled,
      );
    },

    currentMonth(channel) {
      return keyOf(
        DateTime.fromJSDate(clock.now(), { zone: "utc" })
          .setZone(channel.timezone)
          .startOf("month"),
      );
    },

    monthRange: range,

    isMonthAllowed(channel, month) {
      const current = keyOf(
        DateTime.fromJSDate(clock.now(), { zone: "utc" })
          .setZone(channel.timezone)
          .startOf("month"),
      );
      const distance = (current.year - month.year) * 12 + (current.month - month.month);
      return distance >= 0 && distance <= 24;
    },

    async build(ctx, channelId, month) {
      const started = performance.now();
      const permitted = await deps.channels.requirePermission(ctx, channelId, "view_stats");
      if (!permitted.ok) return err(permitted.error);
      const channel = await deps.channels.getChannel({ tenantId: ctx.tenantId }, channelId);
      if (!channel) return err(notFound());
      const bounds = range(channel, month);
      const today = DateTime.fromJSDate(clock.now(), { zone: "utc" })
        .setZone(channel.timezone)
        .toISODate() as string;
      const monthLastDate = bounds.end.minus({ days: 1 }).toISODate() as string;
      const endSnapshotDate = today < monthLastDate ? today : monthLastDate;

      const [end, beforeStart, posts, finance] = await Promise.all([
        snapshotsRepository.latestOnOrBefore(deps.db, ctx.tenantId, channelId, endSnapshotDate),
        snapshotsRepository.latestBefore(deps.db, ctx.tenantId, channelId, bounds.fromDate),
        deps.posts.listPostsInRange(ctx.tenantId, {
          channelIds: [channelId],
          from: bounds.start.toJSDate(),
          to: bounds.end.toJSDate(),
          statuses: ["published", "deleted"],
        }),
        financeRepository.sums(deps.db, ctx.tenantId, channelId, bounds.fromDate, bounds.toDate),
      ]);
      const startCandidate =
        beforeStart ??
        (await snapshotsRepository.earliestBetween(
          deps.db,
          ctx.tenantId,
          channelId,
          bounds.fromDate,
          endSnapshotDate,
        ));
      const deals = await adDealsRepository.byPostIds(
        deps.db,
        ctx.tenantId,
        posts.map((post) => post.id),
      );
      const publishedPosts: PublishedPostSummary[] = posts.map((post) => ({
        id: post.id,
        number: post.number,
        kind: post.kind,
        editorTelegramUserId: post.editorTelegramUserId,
        publishedAt: post.publishedAt ?? post.publishAt ?? bounds.start.toJSDate(),
      }));
      const report = buildMonthReport({
        month,
        today,
        snapshots: {
          startCandidate: startCandidate
            ? { date: startCandidate.date, count: startCandidate.membersCount }
            : null,
          end: end ? { date: end.date, count: end.membersCount } : null,
        },
        posts: publishedPosts,
        deals: deals.map((deal) => ({
          postId: deal.postId,
          priceMinor: deal.priceMinor,
          paid: deal.paid,
        })),
        finance,
      });
      log.info(
        {
          tenantId: ctx.tenantId,
          channelId,
          month: `${month.year}${String(month.month).padStart(2, "0")}`,
          durationMs: Math.round(performance.now() - started),
        },
        "month report built",
      );
      return ok({ channel, month, range: bounds, report });
    },
  };
}
