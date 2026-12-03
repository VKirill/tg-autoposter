import type { Queue } from "bullmq";
import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import { POST_STATS_JOB, type PostStatsJobData } from "../services/stats-service.js";

const STATS_CALLBACK = /^st\|(\d+)\|v$/;

export interface StatsMenuDeps {
  readonly posts: Pick<PostsApi, "findPostByNumber">;
  readonly channels: Pick<ChannelsApi, "requirePermission">;
  readonly statsQueue: Queue;
  /** The manual button only exists when the MTProto keys are configured. */
  readonly viewsEnabled: boolean;
}

/** Callback data of the manual refresh button on published post cards. */
export function statsRefreshCallback(postNo: number): string {
  return encodeCallbackData("st", postNo, "v");
}

/**
 * `st|<postNo>|v`: enqueues a manual stats capture. The minute in the job id
 * deduplicates repeated clicks; the answer is always the refresh acknowledgement.
 */
export function registerStatsMenu(composer: Composer<BotContext>, deps: StatsMenuDeps): void {
  composer.callbackQuery(STATS_CALLBACK, async (ctx, next) => {
    const tenant: TenantContext | undefined = ctx.tenant;
    if (!tenant) return next();
    if (!deps.viewsEnabled) {
      await ctx.answerCallbackQuery();
      return;
    }
    const postNo = Number(ctx.match[1]);
    const post = await deps.posts.findPostByNumber(tenant.tenantId, postNo);
    if (!post || post.status !== "published") {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
      return;
    }
    if (post.channelId) {
      const allowed = await deps.channels.requirePermission(tenant, post.channelId, "view_stats");
      if (!allowed.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t("channels-error-forbidden", { permission: "view_stats" }),
          show_alert: true,
        });
        return;
      }
    }
    const minute = Math.floor(Date.now() / 60_000);
    const data: PostStatsJobData = {
      tenantId: tenant.tenantId,
      postId: post.id,
      checkpoint: "manual",
      requestedBy: tenant.actorTelegramId,
    };
    await deps.statsQueue.add(POST_STATS_JOB, data, {
      jobId: `stats-${post.id}-manual-${minute}`,
      delay: 0,
    });
    await ctx.answerCallbackQuery({ text: ctx.t("analytics-stats-refreshing") });
  });
}
