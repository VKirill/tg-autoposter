import type { Job } from "bullmq";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { deferJob, type JobRegistration } from "../../../infrastructure/queue/index.js";
import { MtprotoError, type MtprotoViews } from "../../../infrastructure/mtproto/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import type { TemplatesModule } from "../../templates/index.js";
import { linksRepository } from "../repositories/links-repository.js";
import { postStatsRepository } from "../repositories/post-stats-repository.js";
import { POST_STATS_JOB, type PostStatsJobData } from "../services/stats-service.js";

export interface PostStatsJobDeps {
  readonly db: Database;
  readonly posts: Pick<PostsApi, "getPostView">;
  readonly channels: Pick<ChannelsApi, "getChannel" | "notifyUsers">;
  readonly templates: Pick<TemplatesModule, "getReactionSummary">;
  readonly views: MtprotoViews | null;
  readonly logger: Logger;
  readonly clock?: Clock;
}

function reactionsObject(entries: readonly { label: string; count: number }[]) {
  if (entries.length === 0) return null;
  return Object.fromEntries(entries.map((entry) => [entry.label, entry.count]));
}

/**
 * `stats/post-stats`: views and forwards through the optional MTProto session plus
 * reactions and clicks at one checkpoint. Flood waits defer, a dead session stores
 * an empty row instead of retrying forever, transient failures rethrow.
 */
export function createPostStatsJob(deps: PostStatsJobDeps): JobRegistration {
  const log = deps.logger.child({ component: "post-stats" });
  const clock = deps.clock ?? systemClock;
  let sessionInvalidLogged = false;

  return {
    queue: "stats",
    name: POST_STATS_JOB,
    async handle(job: Job, token) {
      const data = job.data as PostStatsJobData;
      const views = deps.views;
      if (!views) {
        log.debug({ postId: data.postId }, "post stats skipped: mtproto disabled");
        return { status: "disabled" };
      }
      const post = await deps.posts.getPostView(data.tenantId, data.postId);
      const firstMessage = post?.messageIds[0];
      if (!post || post.status !== "published" || firstMessage === undefined || !post.channelId) {
        return { status: "skipped" };
      }
      const channel = await deps.channels.getChannel({ tenantId: data.tenantId }, post.channelId);
      if (!channel) return { status: "skipped" };

      let viewCount: number | null = null;
      let forwards: number | null = null;
      try {
        const [first] = await views.getViews(
          { chatId: channel.telegramChatId, username: channel.username },
          [firstMessage],
        );
        viewCount = first?.views ?? null;
        forwards = first?.forwards ?? null;
      } catch (error) {
        if (!(error instanceof MtprotoError)) throw error;
        if (error.code === "request_failed") throw error;
        if (error.code === "flood_wait") {
          log.warn({ waitSeconds: error.waitSeconds ?? 0 }, "mtproto flood wait");
          return await deferJob(job, token, (error.waitSeconds ?? 1) * 1000 + 1000);
        }
        if (error.code === "peer_unavailable") {
          log.warn({ channelId: channel.id }, "mtproto peer unavailable");
        }
        if (error.code === "session_invalid" && !sessionInvalidLogged) {
          sessionInvalidLogged = true;
          log.error("mtproto session invalid");
        }
        // peer_unavailable and session_invalid still store the row with empty views.
      }

      const [reactions, clicks] = await Promise.all([
        deps.templates.getReactionSummary(data.tenantId, data.postId),
        linksRepository.totalClicks(deps.db, data.tenantId, [data.postId]),
      ]);
      await postStatsRepository.insert(deps.db, {
        tenantId: data.tenantId,
        postId: data.postId,
        checkpoint: data.checkpoint,
        capturedAt: clock.now(),
        views: viewCount,
        forwards,
        reactions: reactionsObject(reactions),
        clicks,
      });
      log.info(
        {
          tenantId: data.tenantId,
          botId: channel.botId,
          postId: data.postId,
          checkpoint: data.checkpoint,
          hasViews: viewCount !== null,
        },
        "post stats captured",
      );

      if (data.checkpoint === "manual" && data.requestedBy !== undefined) {
        await deps.channels.notifyUsers(
          channel.botId,
          [data.requestedBy],
          "analytics-stats-captured",
          {
            postNo: post.number,
            views: viewCount ?? "—",
            forwards: forwards ?? "—",
            clicks,
          },
        );
      }
      return { status: "captured" };
    },
  };
}
