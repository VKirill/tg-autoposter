import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { DomainError } from "../../../shared/index.js";
import type { createMediaPipelineService } from "../services/media-pipeline-service.js";
import type { createSlideshowService } from "../services/slideshow-service.js";

export const MEDIA_CALLBACK = /^md\|(\d+)\|(ss|su|[rs])$/;

function errorParams(error: DomainError): Record<string, string> {
  return Object.fromEntries(
    Object.entries(error.params).map(([key, value]) => [key, String(value)]),
  );
}

async function alertError(ctx: BotContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t(error.messageKey, errorParams(error)),
    show_alert: true,
  });
}

export function registerMediaActions(
  composer: Composer<BotContext>,
  pipeline: Pick<ReturnType<typeof createMediaPipelineService>, "retry" | "skip">,
  slideshow: Pick<ReturnType<typeof createSlideshowService>, "request" | "undo">,
): void {
  composer.callbackQuery(MEDIA_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) return;
    const [, no, action] = ctx.match as RegExpMatchArray;
    const postNo = Number(no);

    if (action === "ss") {
      const result = await slideshow.request(tenant, postNo);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery({
        text: ctx.t("media-slideshow-queued", { count: result.value.count }),
      });
      return;
    }

    if (action === "su") {
      const result = await slideshow.undo(tenant, postNo);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("media-slideshow-undone") });
      return;
    }

    const result =
      action === "r" ? await pipeline.retry(tenant, postNo) : await pipeline.skip(tenant, postNo);
    if (!result.ok) {
      await alertError(ctx, result.error);
      return;
    }
    await ctx.answerCallbackQuery({
      text:
        action === "r"
          ? ctx.t("media-watermark-retry-queued")
          : ctx.t("media-watermark-skipped", { postNo }),
    });
  });
}
