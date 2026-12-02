import type { Job } from "bullmq";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import type { PostsApi, SystemPostView } from "../../posts/index.js";
import type { AiShortener, AiShortenError } from "../index.js";

export const AI_SHORTEN_JOB = "ai-shorten";

export interface AiShortenData {
  readonly postId: string;
  readonly telegramUserId: number;
}

export interface AiShortenJobDeps {
  readonly posts: Pick<PostsApi, "getPostForSystem" | "replaceContent" | "refreshPreview">;
  readonly aiShortener: AiShortener;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly captionLimit: (post: SystemPostView) => Promise<number>;
  readonly logger: Logger;
}

function keyOf(error: AiShortenError): string {
  return `templates-long-ai-${error.replaceAll("_", "-")}`;
}

export function aiShortenJob(deps: AiShortenJobDeps): JobRegistration {
  const log = deps.logger.child({ job: AI_SHORTEN_JOB });

  async function notify(post: SystemPostView, userId: number, key: string) {
    if (!post.botId) return;
    const handle = await deps.getBotApi(post.botId);
    if (!handle) return;
    const locale = await deps.directory.getUserLocale(userId);
    await handle.api.sendMessage(userId, deps.i18n.t(locale, key));
  }

  return {
    queue: "integrations",
    name: AI_SHORTEN_JOB,
    async handle(job: Job<AiShortenData>) {
      if (!deps.aiShortener.enabled) return { skipped: "disabled" };
      const post = await deps.posts.getPostForSystem(job.data.postId);
      if (!post?.content || !post.botId) throw new Error("post or bot missing");
      const locale = await deps.directory.getUserLocale(job.data.telegramUserId);
      const shortened = await deps.aiShortener.shorten({
        tenantId: post.tenantId,
        telegramUserId: job.data.telegramUserId,
        text: post.content.text,
        entities: post.content.entities,
        maxLength: await deps.captionLimit(post),
        locale,
      });
      if (!shortened.ok) {
        log.error({ postId: post.id, error: shortened.error }, "ai shorten failed");
        await notify(post, job.data.telegramUserId, keyOf(shortened.error));
        return { skipped: shortened.error };
      }
      const tenant: TenantContext = {
        tenantId: post.tenantId,
        botId: post.botId,
        actorTelegramId: job.data.telegramUserId,
        role: "author",
      };
      const replaced = await deps.posts.replaceContent(tenant, post.id, {
        ...post.content,
        text: shortened.value.text,
        entities: shortened.value.entities,
      });
      if (!replaced.ok) throw replaced.error;
      await deps.posts.refreshPreview(tenant, post.id);
      return { shortened: true };
    },
  };
}
