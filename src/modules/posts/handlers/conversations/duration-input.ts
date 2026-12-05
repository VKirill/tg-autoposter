import type { Conversation } from "@grammyjs/conversations";

import type { I18n, I18nParams } from "../../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import {
  encodeCallbackData,
  type TenantContext,
  type TenantRole,
} from "../../../../shared/index.js";
import { parseDurationMinutes } from "../../models/post-lifecycle.js";
import type { LifecycleService } from "../../services/lifecycle-service.js";
import { errorParams } from "../../services/post-errors.js";

export const DURATION_CONVERSATION = "posts-duration-input";
const MAX_ATTEMPTS = 3;

export type DurationField = "unpinAfterMinutes" | "deleteAfterMinutes";
export type LifecycleOrigin = "menu" | "card" | "settings";

export interface DurationConversationArg {
  readonly postId: string;
  readonly postNumber: number;
  readonly field: DurationField;
  readonly origin?: LifecycleOrigin;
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
  /** Redraws the screen the duration dialog came from. */
  renderOrigin?(
    ctx: BotConversationContext,
    tenant: TenantContext,
    postNumber: number,
    origin: LifecycleOrigin,
  ): Promise<void>;
}

/** A custom unpin or delete duration such as `36h` or `1d12h` (up to 3 tries). */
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
    const origin: LifecycleOrigin = arg.origin ?? "settings";
    const cancelData = encodeCallbackData("po", arg.postNumber, "drx");
    const backTarget =
      origin === "menu"
        ? encodeCallbackData("p", arg.postNumber, "menu")
        : origin === "card"
          ? encodeCallbackData("p", arg.postNumber, "card")
          : encodeCallbackData("po", arg.postNumber, "menu");
    const backKeyboard = {
      inline_keyboard: [backRow(t, backTarget)],
    };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(t("posts-duration-prompt"), {
      reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] },
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isDialogInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await answer.answerCallbackQuery();
        answer.log.debug(
          { screen: "duration-input", origin: `post-settings:${arg.postNumber}` },
          "posts dialog cancelled",
        );
        if (deps.renderOrigin) await deps.renderOrigin(answer, tenant, arg.postNumber, origin);
        else await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const text = (answer.message?.text ?? "").trim();
      if (text === "/cancel") {
        return;
      }
      const minutes = parseDurationMinutes(text);
      log.debug({ ok: minutes !== null, attempt, field: arg.field }, "duration input");
      if (minutes === null) {
        await answer.reply(
          t("posts-duration-invalid"),
          attempt === MAX_ATTEMPTS ? { reply_markup: backKeyboard } : {},
        );
        continue;
      }
      // Replays store this value, so return plain text only.
      const outcome = await conversation.external(async () => {
        const patch =
          arg.field === "unpinAfterMinutes"
            ? { pin: true, unpinAfterMinutes: minutes }
            : { deleteAfterMinutes: minutes };
        const result = await deps.lifecycle.updateLifecycleOptions(tenant, arg.postId, patch);
        if (result.ok) {
          const warnings = result.value.warnings.map((w) =>
            t(`posts-lifecycle-warning-${w.replaceAll("_", "-")}`),
          );
          return {
            ok: true,
            text: [t("posts-settings-saved", { postNo: arg.postNumber }), ...warnings].join("\n"),
          };
        }
        if (Array.isArray(result.error)) {
          return {
            ok: false,
            text: result.error
              .map((issue) =>
                issue.code === "lifecycle_minutes_out_of_range"
                  ? t("posts-lifecycle-issue-lifecycle-minutes-out-of-range", {
                      min: issue.min,
                      max: issue.max,
                    })
                  : t("posts-lifecycle-issue-unpin-requires-pin"),
              )
              .join("\n"),
          };
        }
        return { ok: false, text: t(result.error.messageKey, errorParams(result.error)) };
      });
      await answer.reply(
        outcome.text,
        outcome.ok && deps.renderOrigin ? {} : { reply_markup: backKeyboard },
      );
      if (outcome.ok && deps.renderOrigin) {
        await deps.renderOrigin(answer, tenant, arg.postNumber, origin);
      }
      return;
    }
  };
}
