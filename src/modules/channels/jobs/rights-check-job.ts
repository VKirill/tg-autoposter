import { GrammyError } from "grammy";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  type JobRegistration,
  type SchedulerRegistration,
} from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, systemClock, type Clock } from "../../../shared/index.js";
import { allowedActions, snapshotFromChatMember } from "../models/channel-rights.js";
import { channelRepository } from "../repositories/channel-repository.js";
import { memberRepository } from "../repositories/member-repository.js";
import type { ChannelRow } from "../schema.js";
import type { ChannelNotifier } from "../services/channel-notifier.js";
import type { BotApiProvider, TenantDirectory } from "../types.js";

export const RIGHTS_CHECK_JOB = "rights-check";
const PAGE_SIZE = 200;

export interface RightsCheckSummary {
  checked: number;
  lost: number;
  removed: number;
  failed: number;
}

export interface RightsCheckDeps {
  readonly db: Database;
  readonly getBotApi: BotApiProvider;
  readonly notifier: ChannelNotifier;
  readonly directory: TenantDirectory;
  readonly logger: Logger;
  readonly clock?: Clock;
}

type Outcome = "ok" | "lost" | "removed" | "failed";

export function rightsCheckScheduler(timezone: string): SchedulerRegistration {
  return {
    queue: QUEUE_NAMES.maintenance,
    schedulerId: "maintenance-rights-check",
    repeat: { pattern: "0 6 * * *", tz: timezone },
    jobName: RIGHTS_CHECK_JOB,
  };
}

/** Daily: re-read the bot's rights in every active chat and warn about lost ones. */
export function createRightsCheckJob(deps: RightsCheckDeps): {
  registration: JobRegistration;
  run(): Promise<RightsCheckSummary>;
} {
  const { db, notifier } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "rights-check" });

  async function checkChannel(channel: ChannelRow): Promise<Outcome> {
    const ids = { tenantId: channel.tenantId, botId: channel.botId, channelId: channel.id };
    const handle = await deps.getBotApi(channel.botId);
    if (!handle) return "failed";
    try {
      const member = await handle.api.getChatMember(channel.telegramChatId, handle.telegramBotId);
      const snap = snapshotFromChatMember(member);
      const before = allowedActions(channel.kind, channel.botRights);
      const after = allowedActions(channel.kind, snap);
      const lost = [...before].filter((action) => !after.has(action));
      await channelRepository.updateRights(db, channel.id, snap, clock.now());
      log.debug({ ...ids, missing: lost }, "rights checked");
      if (lost.length === 0) return "ok";

      log.warn({ ...ids, lost }, "rights lost");
      const members = await memberRepository.listMembers(db, channel.tenantId, channel.id);
      const recipients = [
        ...(await deps.directory.listTenantAdminIds(channel.tenantId)),
        ...members.filter((m) => m.role === "admin").map((m) => m.telegramUserId),
      ];
      const extra = {
        buttons: [
          [
            {
              labelKey: "channels-btn-open-card",
              callbackData: encodeCallbackData("ch", channel.number, "card"),
            },
          ],
        ],
        translatedParams: { actions: lost.map((action) => `channels-action-${action}`) },
      };
      // notifyUsers drops duplicate ids, so a tenant admin who is also a channel admin gets one message.
      await notifier.notifyUsers(
        channel.botId,
        recipients,
        "channels-rights-lost",
        { title: channel.title },
        extra,
      );
      return "lost";
    } catch (error) {
      const gone =
        error instanceof GrammyError &&
        (error.error_code === 403 ||
          (error.error_code === 400 && /chat not found/i.test(error.description)));
      if (gone) {
        const reason = error.error_code === 403 ? "bot_removed" : "chat_not_found";
        await channelRepository.setActive(db, channel.tenantId, channel.id, false, reason);
        log.info({ ...ids, reason }, "channel removed");
        await notifier.notifyTenantAdmins(channel.tenantId, channel.botId, "channels-removed", {
          title: channel.title,
        });
        return "removed";
      }
      log.warn(
        { ...ids, telegram: describeTelegramError(error) },
        "rights check failed for channel",
      );
      return "failed";
    }
  }

  async function run(): Promise<RightsCheckSummary> {
    const started = clock.nowMs();
    log.info("rights check started");
    const summary: RightsCheckSummary = { checked: 0, lost: 0, removed: 0, failed: 0 };
    let afterId: string | null = null;
    for (;;) {
      const page = await channelRepository.listActivePage(db, afterId, PAGE_SIZE);
      for (const channel of page) {
        summary.checked += 1;
        const outcome = await checkChannel(channel);
        if (outcome !== "ok") summary[outcome] += 1;
      }
      const last = page.at(-1);
      if (!last || page.length < PAGE_SIZE) break;
      afterId = last.id;
    }
    log.info({ ...summary, durationMs: clock.nowMs() - started }, "rights check finished");
    return summary;
  }

  return {
    registration: { queue: QUEUE_NAMES.maintenance, name: RIGHTS_CHECK_JOB, handle: () => run() },
    run,
  };
}
