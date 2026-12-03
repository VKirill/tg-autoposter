import type { Job, Queue } from "bullmq";
import type { Redis } from "ioredis";
import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import {
  SheetsError,
  quoteSheetTitle,
  type SheetsClient,
} from "../../../infrastructure/google/index.js";
import { isLocale, type I18n } from "../../../infrastructure/i18n/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import {
  jobIdFor,
  scheduleJob,
  type JobRegistration,
} from "../../../infrastructure/queue/index.js";
import { systemClock, type Clock, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, ChannelView, TenantDirectory } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import { feedWindow } from "../models/schedule-window.js";
import {
  buildSheetRows,
  type FeedPostWithChannel,
  type SheetRowLabels,
} from "../models/sheet-rows.js";
import { sheetLinkRepository } from "../repositories/sheet-link-repository.js";
import type { SheetLinkRow } from "../schema.js";
import {
  SHEETS_NIGHTLY_JOB,
  SHEETS_SYNC_JOB,
  sheetsDirtyKey,
  sheetsNotifiedKey,
  type SheetsSyncJobData,
} from "../services/sheets-service.js";

export interface SheetsSyncJobDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly integrationsQueue: Queue;
  readonly sheetsClient: SheetsClient | undefined;
  readonly posts: Pick<PostsApi, "listScheduleForFeed">;
  readonly channels: Pick<ChannelsApi, "getChannel" | "listChannels" | "notifyUsers">;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

const RESYNC_DELAY_MS = 60_000;
const NIGHTLY_SPACING_MS = 2_000;

function tenantOf(link: SheetLinkRow): TenantContext {
  return { tenantId: link.tenantId, botId: link.botId, actorTelegramId: 0, role: "owner" };
}

function labelsOf(i18n: I18n, locale: string): SheetRowLabels {
  const resolved = isLocale(locale) ? locale : i18n.defaultLocale;
  return {
    header: i18n.t(resolved, "integrations-sheets-header").split("|"),
    busy: i18n.t(resolved, "integrations-sheets-type-busy"),
    regular: i18n.t(resolved, "integrations-sheets-type-regular"),
    ad: i18n.t(resolved, "integrations-sheets-type-ad"),
    statuses: {
      scheduled: i18n.t(resolved, "integrations-sheets-status-scheduled"),
      publishing: i18n.t(resolved, "integrations-sheets-status-publishing"),
      published: i18n.t(resolved, "integrations-sheets-status-published"),
    },
  };
}

async function channelsOf(
  deps: SheetsSyncJobDeps,
  link: SheetLinkRow,
): Promise<readonly ChannelView[]> {
  const tenant = tenantOf(link);
  if (link.channelId) {
    const channel = await deps.channels.getChannel(tenant, link.channelId);
    return channel ? [channel] : [];
  }
  return deps.channels.listChannels(tenant, { activeOnly: true });
}

function withChannels(
  posts: Awaited<ReturnType<Pick<PostsApi, "listScheduleForFeed">["listScheduleForFeed"]>>,
  channels: readonly ChannelView[],
): FeedPostWithChannel[] {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  return posts.flatMap((post) => {
    const channel = byId.get(post.channelId);
    return channel
      ? [
          {
            ...post,
            channelTitle: channel.title,
            channelTimezone: channel.timezone,
          },
        ]
      : [];
  });
}

async function scheduleAnother(
  deps: SheetsSyncJobDeps,
  linkId: string,
  delayMs: number,
): Promise<void> {
  await scheduleJob(
    deps.integrationsQueue,
    SHEETS_SYNC_JOB,
    { linkId } satisfies SheetsSyncJobData,
    {
      jobId: jobIdFor(SHEETS_SYNC_JOB, linkId),
      delayMs,
      attempts: 5,
      backoff: { type: "exponential", delay: 2_000 },
    },
  );
}

/** `integrations/sheets-sync`: rewrites the whole content-plan tab of one link. */
export function sheetsSyncJob(deps: SheetsSyncJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: SHEETS_SYNC_JOB });
  const clock = deps.clock ?? systemClock;

  async function noticeAccessFailure(link: SheetLinkRow, code: SheetsError["code"]): Promise<void> {
    await sheetLinkRepository.markError(deps.db, link.id, code, clock.now());
    const key = sheetsNotifiedKey(link.id);
    const first = await deps.redis.set(key, "1", "EX", 86_400, "NX");
    if (first === "OK") {
      const locale = await deps.directory.getUserLocale(link.createdBy);
      await deps.channels.notifyUsers(
        link.botId,
        [link.createdBy],
        "integrations-sheets-sync-failed",
        {
          title: link.spreadsheetTitle,
        },
      );
      baseLog.debug(
        { tenantId: link.tenantId, linkId: link.id, locale },
        "sheets access notice sent",
      );
    }
  }

  async function consumeDirty(linkId: string, log: Logger): Promise<void> {
    try {
      const dirty = await deps.redis.getdel(sheetsDirtyKey(linkId));
      if (dirty !== null) {
        await scheduleAnother(deps, linkId, RESYNC_DELAY_MS);
        log.debug({ linkId, delayMs: RESYNC_DELAY_MS }, "sheets sync scheduled");
      }
    } catch (error) {
      log.warn({ err: error, linkId }, "sheets dirty follow-up failed");
    }
  }

  async function process(job: Job<SheetsSyncJobData>): Promise<Record<string, unknown>> {
    const { linkId } = job.data;
    const started = Date.now();
    const log = childLogger(baseLog, { jobId: job.id ?? "", linkId });
    if (!deps.sheetsClient) {
      log.info("sheets sync skipped: disabled");
      return { skipped: "disabled" };
    }
    const link = await sheetLinkRepository.findByIdForJob(deps.db, linkId);
    if (!link) {
      log.info("sheets sync skipped: link deleted");
      return { skipped: "link_deleted" };
    }
    const scopedLog = childLogger(log, {
      tenantId: link.tenantId,
      botId: link.botId,
      spreadsheetId: link.spreadsheetId,
    });

    try {
      const channels = await channelsOf(deps, link);
      const window = feedWindow(clock.now());
      const posts = channels.length
        ? await deps.posts.listScheduleForFeed(
            link.tenantId,
            channels.map((channel) => channel.id),
            window.from,
            window.to,
          )
        : [];
      const locale = await deps.directory.getUserLocale(link.createdBy);
      const built = buildSheetRows(withChannels(posts, channels), {
        detail: link.detail,
        labels: labelsOf(deps.i18n, locale),
        formatDate: (at, timeZone) =>
          DateTime.fromJSDate(at).setZone(timeZone).toFormat("dd.MM.yyyy"),
        formatTime: (at, timeZone) => DateTime.fromJSDate(at).setZone(timeZone).toFormat("HH:mm"),
      });
      if (built.truncated) {
        scopedLog.warn({ rows: built.rows.length - 1 }, "sheets rows truncated");
      }

      const spreadsheet = await deps.sheetsClient.getSpreadsheet(link.spreadsheetId);
      if (!spreadsheet.sheets.some((sheet) => sheet.title === link.sheetTitle)) {
        await deps.sheetsClient.addSheet(link.spreadsheetId, link.sheetTitle);
      }
      const tab = quoteSheetTitle(link.sheetTitle);
      await deps.sheetsClient.clearRange(link.spreadsheetId, `${tab}!A2:F`);
      await deps.sheetsClient.writeRange(
        link.spreadsheetId,
        `${tab}!A1:F${built.rows.length}`,
        built.rows,
      );
      await sheetLinkRepository.markSynced(deps.db, link.id, clock.now());
      const durationMs = Date.now() - started;
      scopedLog.info(
        { rows: built.rows.length - 1, truncated: built.truncated, durationMs },
        "sheets synced",
      );
      return { synced: true, rows: built.rows.length - 1, truncated: built.truncated };
    } catch (error) {
      if (error instanceof SheetsError) {
        if (error.code === "sheets_forbidden" || error.code === "sheets_not_found") {
          await noticeAccessFailure(link, error.code);
          scopedLog.warn({ code: error.code }, "sheets sync failed: access");
          return { failed: error.code, retry: false };
        }
        const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 5);
        if (lastAttempt) {
          scopedLog.error({ code: error.code, err: error }, "sheets sync failed");
        }
      } else {
        const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 5);
        if (lastAttempt) scopedLog.error({ err: error }, "sheets sync failed");
      }
      throw error;
    } finally {
      await consumeDirty(linkId, scopedLog);
    }
  }

  return {
    queue: "integrations",
    name: SHEETS_SYNC_JOB,
    handle: (job) => process(job as Job<SheetsSyncJobData>),
  };
}

/** `integrations/sheets-nightly`: full-sync fan-out, spaced to avoid a Google rate spike. */
export function sheetsNightlyJob(deps: SheetsSyncJobDeps): JobRegistration {
  return {
    queue: "integrations",
    name: SHEETS_NIGHTLY_JOB,
    async handle() {
      if (!deps.sheetsClient) {
        deps.logger.info("sheets nightly sync skipped: disabled");
        return { skipped: "disabled" };
      }
      const links = await sheetLinkRepository.listAll(deps.db);
      for (const [index, link] of links.entries()) {
        await scheduleAnother(deps, link.id, index * NIGHTLY_SPACING_MS);
      }
      deps.logger.info({ links: links.length }, "sheets nightly sync enqueued");
      return { links: links.length };
    },
  };
}
