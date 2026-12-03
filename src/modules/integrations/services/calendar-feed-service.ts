import ical from "ical-generator";

import type { Database } from "../../../infrastructure/db/index.js";
import { isLocale, type I18n, type Locale } from "../../../infrastructure/i18n/index.js";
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
import type { ChannelsApi, TenantDirectory } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import {
  FEED_FILE_PATTERN,
  buildFeedEvents,
  feedWindow,
  generateFeedToken,
  hashFeedToken,
  type FeedDetail,
  type FeedLabels,
} from "../models/calendar-feed.js";
import { calendarFeedRepository } from "../repositories/calendar-feed-repository.js";
import type { CalendarFeedRow } from "../schema.js";

export interface CalendarFeedStatus {
  readonly feed: CalendarFeedRow | null;
}

export interface CalendarFeedLink {
  readonly feed: CalendarFeedRow;
  /** Shown exactly once in the chat; never logged or stored. */
  readonly url: string;
}

export interface RenderedCalendarFeed {
  readonly body: string;
  readonly filename: string;
}

export interface CalendarFeedService {
  isEnabled(): boolean;
  getStatus(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<CalendarFeedStatus, DomainError>>;
  createLink(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<CalendarFeedLink, DomainError>>;
  setDetail(
    tenant: TenantContext,
    channelId: string,
    detail: FeedDetail,
  ): Promise<Result<CalendarFeedRow, DomainError>>;
  revoke(tenant: TenantContext, channelId: string): Promise<Result<void, DomainError>>;
  renderFeed(tokenFile: string): Promise<RenderedCalendarFeed | null>;
}

export interface CalendarFeedServiceDeps {
  readonly db: Database;
  readonly posts: Pick<PostsApi, "listScheduleForFeed">;
  readonly channels: Pick<ChannelsApi, "getChannel" | "requirePermission">;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly publicBaseUrl: string | undefined;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function disabledError(): DomainError {
  return new DomainError("calendar_feed_disabled", "integrations-ics-disabled");
}

function noFeedError(): DomainError {
  return new DomainError("calendar_feed_not_found", "integrations-ics-none");
}

function publicOrigin(publicBaseUrl: string): string {
  return publicBaseUrl.replace(/\/+$/, "");
}

function feedHost(publicBaseUrl: string): string {
  try {
    return new URL(publicBaseUrl).host;
  } catch {
    return "localhost";
  }
}

function slugify(value: string): string {
  const slug = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug === "" ? "channel" : slug;
}

/** Secret-link client calendars: creation, rotation, revocation and anonymous rendering. */
export function createCalendarFeedService(deps: CalendarFeedServiceDeps): CalendarFeedService {
  const log = deps.logger.child({ component: "calendar-feed" });
  const clock = deps.clock ?? systemClock;

  function enabled(): boolean {
    return deps.publicBaseUrl !== undefined;
  }

  async function checkPermission(tenant: TenantContext, channelId: string) {
    return deps.channels.requirePermission(tenant, channelId, "manage_channel");
  }

  async function localeOf(tenant: TenantContext): Promise<Locale> {
    if (tenant.actorTelegramId === 0) return deps.i18n.defaultLocale;
    return deps.directory.getUserLocale(tenant.actorTelegramId);
  }

  function labelsOf(localeValue: string): { locale: Locale; labels: FeedLabels } {
    const locale = isLocale(localeValue) ? localeValue : deps.i18n.defaultLocale;
    return {
      locale,
      labels: {
        busy: deps.i18n.t(locale, "integrations-ics-event-busy"),
        regular: deps.i18n.t(locale, "integrations-ics-event-regular"),
        ad: deps.i18n.t(locale, "integrations-ics-event-ad"),
      },
    };
  }

  return {
    isEnabled: enabled,

    async getStatus(tenant, channelId) {
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const feed = await calendarFeedRepository.findActiveByChannel(
        deps.db,
        tenant.tenantId,
        channelId,
      );
      log.debug(
        { tenantId: tenant.tenantId, botId: tenant.botId, channelId, active: feed !== null },
        "calendar feed status loaded",
      );
      return ok({ feed });
    },

    async createLink(tenant, channelId) {
      if (!enabled()) return err(disabledError());
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const token = generateFeedToken();
      const locale = await localeOf(tenant);
      const feed = await calendarFeedRepository.createReplacingActive(
        deps.db,
        tenant.tenantId,
        channelId,
        {
          tokenHash: hashFeedToken(token),
          detail: "busy",
          locale,
          createdBy: tenant.actorTelegramId,
        },
      );
      log.info(
        { tenantId: tenant.tenantId, botId: tenant.botId, channelId, feedId: feed.id },
        "calendar feed created",
      );
      return ok({
        feed,
        url: `${publicOrigin(deps.publicBaseUrl ?? "")}/ics/${token}.ics`,
      });
    },

    async setDetail(tenant, channelId, detail) {
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const feed = await calendarFeedRepository.setDetail(
        deps.db,
        tenant.tenantId,
        channelId,
        detail,
      );
      if (!feed) return err(noFeedError());
      log.info(
        { tenantId: tenant.tenantId, botId: tenant.botId, channelId, feedId: feed.id, detail },
        "calendar feed detail changed",
      );
      return ok(feed);
    },

    async revoke(tenant, channelId) {
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const feed = await calendarFeedRepository.revoke(
        deps.db,
        tenant.tenantId,
        channelId,
        clock.now(),
      );
      if (!feed) return err(noFeedError());
      log.info(
        { tenantId: tenant.tenantId, botId: tenant.botId, channelId, feedId: feed.id },
        "calendar feed revoked",
      );
      return ok(undefined);
    },

    async renderFeed(tokenFile) {
      const started = Date.now();
      const match = FEED_FILE_PATTERN.exec(tokenFile);
      if (!match?.[1] || !deps.publicBaseUrl) return null;
      const row = await calendarFeedRepository.findActiveByTokenHash(
        deps.db,
        hashFeedToken(match[1]),
      );
      if (!row) return null;

      try {
        const channel = await deps.channels.getChannel({ tenantId: row.tenantId }, row.channelId);
        const window = feedWindow(clock.now());
        const posts = await deps.posts.listScheduleForFeed(
          row.tenantId,
          [row.channelId],
          window.from,
          window.to,
        );
        const { locale, labels } = labelsOf(row.locale);
        const events = buildFeedEvents(posts, {
          detail: row.detail,
          host: feedHost(deps.publicBaseUrl),
          labels,
        });
        const calendar = ical({
          name: channel?.title ?? "Content plan",
          prodId: {
            company: "tg-autoposter",
            product: "content-plan",
            language: locale.toUpperCase(),
          },
          ttl: 900,
        });
        calendar.x([{ key: "X-WR-TIMEZONE", value: channel?.timezone ?? "UTC" }]);
        for (const event of events) {
          calendar.createEvent({
            id: event.uid,
            start: event.start,
            end: event.end,
            summary: event.summary,
            ...(event.url ? { url: event.url } : {}),
          });
        }
        const filename = `${slugify(channel?.username ?? channel?.title ?? "channel")}.ics`;
        log.debug(
          {
            tenantId: row.tenantId,
            channelId: row.channelId,
            feedId: row.id,
            events: events.length,
            durationMs: Date.now() - started,
          },
          "calendar feed served",
        );
        return { body: calendar.toString(), filename };
      } catch (error) {
        log.warn(
          { err: error, tenantId: row.tenantId, channelId: row.channelId, feedId: row.id },
          "calendar feed render failed",
        );
        throw error;
      }
    },
  };
}
