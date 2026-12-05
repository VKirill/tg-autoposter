import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData } from "../../../shared/index.js";
import type { LifecycleService } from "../services/lifecycle-service.js";
import { alertError, showMenu } from "./post-menu.js";

export const REMINDER_CALLBACK = /^pl\|(\d+)\|(done|later)$/;

/** `pl|<n>|done` and `pl|<n>|later` under a delete reminder. */
export function registerReminderCallbacks(
  composer: Composer<BotContext>,
  deps: { readonly lifecycle: LifecycleService },
): void {
  composer.callbackQuery(REMINDER_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const postNumber = Number(ctx.match[1]);
    if (ctx.match[2] === "done") {
      const result = await deps.lifecycle.markManuallyDeleted(tenant, postNumber);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      await showMenu(ctx, ctx.t("posts-lifecycle-marked-deleted", { postNo: postNumber }), {
        inline_keyboard: [
          [
            {
              text: ctx.t("posts-lifecycle-open-post"),
              callback_data: encodeCallbackData("p", postNumber, "card"),
            },
          ],
        ],
      });
      return;
    }
    const result = await deps.lifecycle.remindLater(tenant, postNumber);
    if (!result.ok) {
      await alertError(ctx, result.error);
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("posts-lifecycle-remind-scheduled") });
  });
}
