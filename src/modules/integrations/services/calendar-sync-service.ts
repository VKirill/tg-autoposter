import type { Queue } from "bullmq";

import type { Database } from "../../../infrastructure/db/index.js";
import type { CalendarClient, CalendarError } from "../../../infrastructure/google/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DomainError,
  TimeoutError,
  err,
  ok,
  tenantLogContext,
  withTimeout,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, TenantDirectory } from "../../channels/index.js";
import type { ScheduleChangedEvent } from "../../posts/index.js";
import { calendarLinkRepository } from "../repositories/calendar-link-repository.js";
import type { CalendarLinkRow } from "../schema.js";

export const CALENDAR_SYNC_POST_JOB = "calendar-sync-post";
export const CALENDAR_SYNC_LINK_JOB = "calendar-sync-link";
export const CALENDAR_NIGHTLY_JOB = "calendar-nightly";
export const CALENDAR_NIGHTLY_SCHEDULER_ID = "maintenance-calendar-nightly";
export const CALENDAR_POST_DELAY_MS = 5_000;
export const CALENDAR_NIGHTLY_SPACING_MS = 2_000;

const VERIFY_TIMEOUT_MS = 7_000;
const EMAIL_ID_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export interface CalendarSyncPostJobData {
  readonly linkId: string;
  readonly postId: string;
}

export interface CalendarSyncLinkJobData {
  readonly linkId: string;
}

export interface CalendarLinkStatus {
  readonly link: CalendarLinkRow | null;
}

export interface CalendarSyncService {
  isEnabled(): boolean;
  serviceAccountEmail(): string | null;
  parseCalendarId(input: string): string | null;
  connect(
    tenant: TenantContext,
    input: { channelId: string; input: string },
  ): Promise<Result<CalendarLinkRow, DomainError>>;
  status(
    tenant: TenantContext,
    channelId: string,
  ): Promise<Result<CalendarLinkStatus, DomainError>>;
  syncNow(tenant: TenantContext, channelId: string): Promise<Result<void, DomainError>>;
  disconnect(tenant: TenantContext, channelId: string): Promise<Result<void, DomainError>>;
  /** Posts-module listener: one delayed upsert/delete per changed post. */
  onScheduleChanged(event: ScheduleChangedEvent): Promise<void>;
}

export interface CalendarSyncServiceDeps {
  readonly db: Database;
  readonly integrationsQueue: Queue;
  readonly calendarClient: CalendarClient | undefined;
  readonly serviceAccountEmail: string | undefined;
  readonly channels: Pick<ChannelsApi, "requirePermission">;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
}

export function calendarPostJobId(postId: string): string {
  return `calendar-post-${postId}`;
}

export function calendarLinkJobId(linkId: string): string {
  return `calendar-link-${linkId}`;
}

export function calendarNotifiedKey(linkId: string): string {
  return `integrations:gcal:notified:${linkId}`;
}

function bareCalendarId(input: string): string | null {
  return EMAIL_ID_PATTERN.test(input) ? input : null;
}

function decodeCid(value: string): string | null {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    return Buffer.from(padded, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/** Accepts a bare calendar id, an embed/share URL with `src`, or an old `cid` base64 link. */
export function parseCalendarId(input: string): string | null {
  const trimmed = input.trim();
  const bare = bareCalendarId(trimmed);
  if (bare) return bare;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!/(^|\.)google\.com$/i.test(url.hostname)) return null;

  const src = url.searchParams.get("src");
  if (src) return bareCalendarId(src);

  const cid = url.searchParams.get("cid");
  if (!cid) return null;
  const decoded = decodeCid(cid);
  return decoded ? bareCalendarId(decoded) : null;
}

function disabledError(): DomainError {
  return new DomainError("gcal_disabled", "integrations-gcal-disabled");
}

function badIdError(): DomainError {
  return new DomainError("gcal_bad_id", "integrations-gcal-bad-id");
}

function noAccessError(email: string): DomainError {
  return new DomainError("gcal_no_access", "integrations-gcal-no-access", { email });
}

function genericError(): DomainError {
  return new DomainError("gcal_unavailable", "common-error-generic");
}

function linkNotFoundError(): DomainError {
  return new DomainError("gcal_link_not_found", "common-error-not-found");
}

function isCalendarError(error: unknown): error is CalendarError {
  return error instanceof Error && error.name === "CalendarError" && "code" in error;
}

/** Google Calendar connection and post-change enqueue policy; API writes happen in jobs. */
export function createCalendarSyncService(deps: CalendarSyncServiceDeps): CalendarSyncService {
  const log = deps.logger.child({ component: "calendar-sync" });

  function enabled(): boolean {
    return deps.calendarClient !== undefined && deps.serviceAccountEmail !== undefined;
  }

  async function checkPermission(tenant: TenantContext, channelId: string) {
    return deps.channels.requirePermission(tenant, channelId, "manage_channel");
  }

  async function scheduleLinkSync(linkId: string, delayMs: number) {
    return scheduleJob(
      deps.integrationsQueue,
      CALENDAR_SYNC_LINK_JOB,
      { linkId } satisfies CalendarSyncLinkJobData,
      {
        jobId: calendarLinkJobId(linkId),
        delayMs,
        attempts: 5,
        backoff: { type: "exponential", delay: 2_000 },
      },
    );
  }

  async function connectError(error: unknown, email: string): Promise<DomainError> {
    if (isCalendarError(error)) {
      if (error.code === "gcal_forbidden" || error.code === "gcal_not_found") {
        return noAccessError(email);
      }
    }
    if (error instanceof TimeoutError) return genericError();
    return genericError();
  }

  return {
    isEnabled: enabled,
    serviceAccountEmail: () => deps.serviceAccountEmail ?? null,
    parseCalendarId,

    async connect(tenant, input) {
      if (!enabled() || !deps.calendarClient || !deps.serviceAccountEmail) {
        return err(disabledError());
      }
      const permission = await checkPermission(tenant, input.channelId);
      if (!permission.ok) return permission;
      const calendarId = parseCalendarId(input.input);
      if (!calendarId) return err(badIdError());

      let calendar;
      try {
        calendar = await withTimeout(
          deps.calendarClient.getCalendar(calendarId),
          VERIFY_TIMEOUT_MS,
          "verify calendar",
        );
      } catch (error) {
        return err(await connectError(error, deps.serviceAccountEmail));
      }

      const locale =
        tenant.actorTelegramId === 0
          ? deps.i18n.defaultLocale
          : await deps.directory.getUserLocale(tenant.actorTelegramId);
      const link = await calendarLinkRepository.upsertForChannel(deps.db, {
        tenantId: tenant.tenantId,
        channelId: input.channelId,
        botId: tenant.botId,
        calendarId,
        calendarSummary: calendar.summary,
        locale,
        createdBy: tenant.actorTelegramId,
      });
      await scheduleLinkSync(link.id, 0);
      log.info(
        { ...tenantLogContext(tenant), linkId: link.id, channelId: input.channelId },
        "calendar connected",
      );
      return ok(link);
    },

    async status(tenant, channelId) {
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const link = await calendarLinkRepository.findByChannel(deps.db, tenant.tenantId, channelId);
      return ok({ link });
    },

    async syncNow(tenant, channelId) {
      if (!enabled()) return err(disabledError());
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const link = await calendarLinkRepository.findByChannel(deps.db, tenant.tenantId, channelId);
      if (!link) return err(linkNotFoundError());
      await scheduleLinkSync(link.id, 0);
      return ok(undefined);
    },

    async disconnect(tenant, channelId) {
      const permission = await checkPermission(tenant, channelId);
      if (!permission.ok) return permission;
      const link = await calendarLinkRepository.findByChannel(deps.db, tenant.tenantId, channelId);
      if (!link) return err(linkNotFoundError());
      await calendarLinkRepository.remove(deps.db, tenant.tenantId, link.id);
      log.info(
        { ...tenantLogContext(tenant), linkId: link.id, channelId },
        "calendar disconnected",
      );
      return ok(undefined);
    },

    async onScheduleChanged(event) {
      if (!enabled()) return;
      const link = await calendarLinkRepository.findByChannel(
        deps.db,
        event.tenantId,
        event.channelId,
      );
      if (!link) return;
      await scheduleJob(
        deps.integrationsQueue,
        CALENDAR_SYNC_POST_JOB,
        { linkId: link.id, postId: event.postId } satisfies CalendarSyncPostJobData,
        {
          jobId: calendarPostJobId(event.postId),
          delayMs: CALENDAR_POST_DELAY_MS,
          attempts: 5,
          backoff: { type: "exponential", delay: 2_000 },
        },
      );
      log.debug(
        { tenantId: event.tenantId, linkId: link.id, postId: event.postId },
        "calendar post sync scheduled",
      );
    },
  };
}
