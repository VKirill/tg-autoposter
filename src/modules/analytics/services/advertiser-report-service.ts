import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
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
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import type { TemplatesModule } from "../../templates/index.js";
import { linksRepository } from "../repositories/links-repository.js";
import { postStatsRepository } from "../repositories/post-stats-repository.js";
import { snapshotsRepository } from "../repositories/snapshots-repository.js";

export interface AdvertiserReportServiceDeps {
  readonly db: Database;
  readonly posts: Pick<
    PostsApi,
    "findPostByNumber" | "getPostSummary" | "getPostContent" | "messageLink"
  >;
  readonly channels: Pick<ChannelsApi, "requirePermission" | "getChannel">;
  readonly templates: Pick<TemplatesModule, "getReactionSummary">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export interface AdvertiserReportService {
  send(
    ctx: TenantContext,
    postNo: number,
    locale: Locale,
    deliver: (text: string) => Promise<unknown>,
  ): Promise<Result<void, DomainError>>;
}

const postNotFound = () => new DomainError("post_not_found", "posts-error-not-found");

function numberOrDash(value: number | null | undefined, locale: string): string {
  return value === null || value === undefined
    ? "—"
    : new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US").format(value);
}

/** Forwardable per-placement report for an advertiser. */
export function createAdvertiserReportService(
  deps: AdvertiserReportServiceDeps,
): AdvertiserReportService {
  const log = deps.logger.child({ component: "advertiser-report" });
  const clock = deps.clock ?? systemClock;

  return {
    async send(ctx, postNo, locale, deliver) {
      const postRef = await deps.posts.findPostByNumber(ctx.tenantId, postNo);
      if (!postRef || postRef.kind !== "ad" || !postRef.channelId) return err(postNotFound());
      if (postRef.status !== "published" && postRef.status !== "deleted") {
        return err(postNotFound());
      }
      const permitted = await deps.channels.requirePermission(ctx, postRef.channelId, "manage_ads");
      if (!permitted.ok) return err(permitted.error);
      const [post, channel, content] = await Promise.all([
        deps.posts.getPostSummary(ctx.tenantId, postRef.id),
        deps.channels.getChannel({ tenantId: ctx.tenantId }, postRef.channelId),
        deps.posts.getPostContent(ctx.tenantId, postRef.id),
      ]);
      if (!post || !channel) return err(postNotFound());

      const today = DateTime.fromJSDate(clock.now(), { zone: "utc" })
        .setZone(channel.timezone)
        .toISODate() as string;
      const [statsRows, clickRows, reactions, snapshot] = await Promise.all([
        postStatsRepository.forPost(deps.db, ctx.tenantId, post.id),
        linksRepository.clicksByButton(deps.db, ctx.tenantId, post.id),
        deps.templates.getReactionSummary(ctx.tenantId, post.id),
        snapshotsRepository.latestOnOrBefore(deps.db, ctx.tenantId, channel.id, today),
      ]);
      const latest = new Map<string, number | null>();
      for (const row of statsRows) {
        if (row.checkpoint === "1h" || row.checkpoint === "24h" || row.checkpoint === "48h") {
          latest.set(row.checkpoint, row.views);
        }
      }
      const v1 = latest.get("1h");
      const v24 = latest.get("24h");
      const v48 = latest.get("48h");
      const firstMessage = post.messageIds[0];
      const link =
        firstMessage === undefined
          ? null
          : deps.posts.messageLink(
              { username: channel.username, telegramChatId: channel.telegramChatId },
              firstMessage,
            );
      const publishedAt = post.publishedAt ?? post.publishAt;
      const flatButtons = (content?.buttons ?? []).flat();
      const buttonLines = clickRows.map((row) =>
        deps.i18n.t(locale, "analytics-advertiser-button-line", {
          text: flatButtons[row.buttonIndex]?.text ?? "—",
          clicks: row.clicks,
        }),
      );
      const totalClicks = clickRows.reduce((sum, row) => sum + row.clicks, 0);
      const reactionText =
        reactions.length === 0
          ? "—"
          : reactions.map((entry) => `${entry.label} ${entry.count}`).join(" · ");
      const missingViews = v1 == null || v24 == null || v48 == null;
      const text = deps.i18n.t(locale, "analytics-advertiser-report", {
        channel: channel.title,
        link: link ?? "—",
        publishedAt: publishedAt
          ? DateTime.fromJSDate(publishedAt, { zone: "utc" })
              .setZone(channel.timezone)
              .toFormat("dd.MM.yyyy HH:mm")
          : "—",
        v1: numberOrDash(v1, locale),
        v24: numberOrDash(v24, locale),
        v48: numberOrDash(v48, locale),
        clicks: new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US").format(totalClicks),
        buttons: buttonLines.length > 0 ? buttonLines.join("\n") : "—",
        reactions: reactionText,
        members: snapshot
          ? new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US").format(snapshot.membersCount)
          : "—",
      });
      await deliver(
        missingViews ? `${text}\n\n${deps.i18n.t(locale, "analytics-report-views-note")}` : text,
      );
      log.info({ postId: post.id }, "advertiser report sent");
      return ok(undefined);
    },
  };
}
