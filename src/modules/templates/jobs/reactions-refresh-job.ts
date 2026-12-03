import type { Job, Queue } from "bullmq";

import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  deferJob,
  jobIdFor,
  type BotRateLimiter,
  type JobRegistration,
  type RateLimitChatType,
} from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import type { BotApiProvider } from "../../channels/index.js";
import { toInlineKeyboard } from "../models/apply-template.js";
import type { StoredKeyboard } from "../models/template-values.js";

export const REACTIONS_REFRESH_JOB = "reactions-refresh";
/** Clicks inside this window share one keyboard edit. */
export const REACTIONS_REFRESH_DELAY_MS = 2_000;

/**
 * Everything the job needs is known at click time, so the job reads no post rows.
 * `chatType` picks the per-chat edit limit.
 */
export interface ReactionsRefreshData {
  readonly postId: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly postNumber: number;
  readonly chatType: RateLimitChatType;
}

/** The keyboard and counters the job redraws. */
export interface ReactionsRefreshStore {
  findKeyboard(
    postId: string,
  ): Promise<{ tenantId: string; chatId: number; messageId: number; rows: StoredKeyboard } | null>;
  findCounters(
    postId: string,
  ): Promise<{ tenantId: string; emojis: readonly string[]; counts: readonly number[] } | null>;
  removeKeyboard(postId: string): Promise<void>;
}

/** One delayed job per post: BullMQ ignores a second `add` with the same id (throttle). */
export async function enqueueReactionsRefresh(
  queue: Pick<Queue, "add">,
  data: ReactionsRefreshData,
): Promise<void> {
  await queue.add(REACTIONS_REFRESH_JOB, data, {
    jobId: jobIdFor(REACTIONS_REFRESH_JOB, data.postId),
    delay: REACTIONS_REFRESH_DELAY_MS,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

export interface ReactionsRefreshDeps {
  readonly store: ReactionsRefreshStore;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: Pick<BotRateLimiter, "acquire">;
  readonly logger: Logger;
}

export function reactionsRefreshJob(deps: ReactionsRefreshDeps): JobRegistration {
  return {
    queue: "post-lifecycle",
    name: REACTIONS_REFRESH_JOB,
    async handle(job: Job<ReactionsRefreshData>, token) {
      const started = Date.now();
      const { postId, tenantId, botId, postNumber, chatType } = job.data;
      const log = deps.logger.child({ job: REACTIONS_REFRESH_JOB, tenantId, botId, postId });
      const [keyboard, counters] = await Promise.all([
        deps.store.findKeyboard(postId),
        deps.store.findCounters(postId),
      ]);
      if (keyboard?.tenantId !== tenantId || counters?.tenantId !== tenantId) {
        log.debug("reaction refresh skipped: no keyboard or counters");
        return { skipped: "missing" };
      }

      const decision = await deps.rateLimiter.acquire(botId, keyboard.chatId, chatType);
      if (!decision.ok) {
        log.debug({ waitMs: decision.waitMs }, "reaction refresh deferred by rate limiter");
        return deferJob(job, token, decision.waitMs);
      }
      const handle = await deps.getBotApi(botId);
      if (!handle) {
        log.warn({ code: "bot_unavailable" }, "reaction refresh failed");
        return { skipped: "bot_unavailable" };
      }

      try {
        await handle.api.editMessageReplyMarkup(keyboard.chatId, keyboard.messageId, {
          reply_markup: {
            inline_keyboard: toInlineKeyboard(keyboard.rows, {
              postNumber,
              emojis: counters.emojis,
              counts: counters.counts,
              purpose: "publish",
            }),
          },
        });
      } catch (error) {
        const described = describeTelegramError(error);
        const description = described.description ?? "";
        if (described.errorCode === 400 && description.includes("message is not modified")) {
          return { refreshed: false };
        }
        if (described.errorCode === 400 && description.includes("message to edit not found")) {
          await deps.store.removeKeyboard(postId);
          log.info("reaction keyboard dropped: message deleted");
          return { skipped: "message_deleted" };
        }
        if (described.errorCode === 400 || described.errorCode === 403) {
          log.warn(
            { error_code: described.errorCode, description: described.description },
            "reaction refresh failed",
          );
          return { skipped: "rejected" };
        }
        throw error;
      }
      log.info(
        { channelId: keyboard.chatId, durationMs: Date.now() - started },
        "reaction counters refreshed",
      );
      return { refreshed: true };
    },
  };
}
