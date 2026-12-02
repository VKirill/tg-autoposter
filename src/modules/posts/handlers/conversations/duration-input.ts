import type { Conversation } from "@grammyjs/conversations";

import type { I18n, I18nParams } from "../../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../../infrastructure/logger/index.js";
import type {
  BotContext,
  BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import type { TenantContext, TenantRole } from "../../../../shared/index.js";
import { parseDurationMinutes } from "../../models/post-lifecycle.js";
import type { LifecycleService } from "../../services/lifecycle-service.js";
import { errorParams } from "../../services/post-errors.js";

export const DURATION_CONVERSATION = "posts-duration-input";
const MAX_ATTEMPTS = 3;

export type DurationField = "unpinAfterMinutes" | "deleteAfterMinutes";

export interface DurationConversationArg {
  readonly postId: string;
  readonly postNumber: number;
  readonly field: DurationField;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface DurationConversationDeps {
  readonly i18n: I18n;
  readonly lifecycle: LifecycleService;
  readonly logger: Logger;
}

/** A custom unpin or delete duration such as `36ч` or `1д12ч` (up to 3 tries). */
export function createDurationConversation(deps: DurationConversationDeps) {
  const log = deps.logger.child({ conversation: DURATION_CONVERSATION });
  return async function durationConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: DurationConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const tenant: TenantContext = {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    };
    await ctx.reply(t("posts-duration-prompt"));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text.trim();
      if (text === "/cancel") {
        await answer.reply(t("posts-duration-cancelled"));
        return;
      }
      const minutes = parseDurationMinutes(text);
      log.debug({ ok: minutes !== null, attempt, field: arg.field }, "duration input");
      if (minutes === null) {
        await answer.reply(t("posts-duration-invalid"));
        continue;
      }
      // Replays store this value, so return plain text only.
      const reply = await conversation.external(async () => {
        const result = await deps.lifecycle.updateLifecycleOptions(tenant, arg.postId, {
          [arg.field]: minutes,
        });
        if (result.ok) {
          const warnings = result.value.warnings.map((w) =>
            t(`posts-lifecycle-warning-${w.replaceAll("_", "-")}`),
          );
          return [t("posts-settings-saved", { postNo: arg.postNumber }), ...warnings].join("\n");
        }
        if (Array.isArray(result.error)) {
          return result.error
            .map((issue) =>
              issue.code === "lifecycle_minutes_out_of_range"
                ? t("posts-lifecycle-issue-lifecycle-minutes-out-of-range", {
                    min: issue.min,
                    max: issue.max,
                  })
                : t("posts-lifecycle-issue-unpin-requires-pin"),
            )
            .join("\n");
        }
        return t(result.error.messageKey, errorParams(result.error));
      });
      await answer.reply(reply);
      return;
    }
    await ctx.reply(t("posts-duration-cancelled"));
  };
}
