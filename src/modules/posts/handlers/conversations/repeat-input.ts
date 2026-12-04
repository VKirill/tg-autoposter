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
  type Clock,
  type TenantContext,
  type TenantRole,
} from "../../../../shared/index.js";
import { parseRepeatLimit, type RepeatRule } from "../../models/repeat-rule.js";
import { errorParams } from "../../services/post-errors.js";
import type { RepeatService } from "../../services/repeat-service.js";

export const REPEAT_CONVERSATION = "posts-repeat-input";
const MAX_ATTEMPTS = 3;

export interface RepeatConversationArg {
  /** `hours`: every N hours; `limit`: end date or number of runs. */
  readonly mode: "hours" | "limit";
  readonly postNumber: number;
  readonly timezone: string;
  readonly rule: RepeatRule | null;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface RepeatConversationDeps {
  readonly i18n: I18n;
  readonly repeat: RepeatService;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Redraws the repeat menu the dialog came from. */
  renderOrigin?(
    ctx: BotConversationContext,
    tenant: TenantContext,
    postNumber: number,
  ): Promise<void>;
}

function withoutLimit(rule: RepeatRule): RepeatRule {
  const { until: _until, maxCount: _maxCount, ...rest } = rule;
  return rest as RepeatRule;
}

/** Every-N-hours interval or a repeat limit, typed by the editor (up to 3 tries). */
export function createRepeatConversation(deps: RepeatConversationDeps) {
  const log = deps.logger.child({ conversation: REPEAT_CONVERSATION });
  return async function repeatConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: RepeatConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const tenant: TenantContext = {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    };
    const cancelData = encodeCallbackData("rp", arg.postNumber, "rcx");
    const backKeyboard = {
      inline_keyboard: [backRow(t, encodeCallbackData("rp", arg.postNumber, "menu"))],
    };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(
      t(arg.mode === "hours" ? "posts-repeat-hours-prompt" : "posts-repeat-limit-prompt"),
      { reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] } },
    );
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isDialogInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await answer.answerCallbackQuery();
        answer.log.debug(
          { screen: "repeat-input", origin: `repeat-menu:${arg.postNumber}` },
          "posts dialog cancelled",
        );
        if (deps.renderOrigin) await deps.renderOrigin(answer, tenant, arg.postNumber);
        else await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const text = (answer.message?.text ?? "").trim();
      if (text === "/cancel") {
        return;
      }
      let rule: RepeatRule | null = null;
      if (arg.mode === "hours") {
        if (/^\d{1,3}$/.test(text)) rule = { kind: "every_hours", hours: Number(text) };
      } else if (arg.rule) {
        const now = await conversation.external(() => deps.clock.nowMs());
        const limit = parseRepeatLimit(text, arg.timezone, new Date(now));
        if (limit) rule = { ...withoutLimit(arg.rule), ...limit };
      }
      log.debug({ ok: rule !== null, attempt, mode: arg.mode }, "repeat input");
      if (!rule) {
        await answer.reply(
          t("posts-duration-invalid"),
          attempt === MAX_ATTEMPTS ? { reply_markup: backKeyboard } : {},
        );
        continue;
      }
      const value = rule;
      // Replays store this value, so return plain text only.
      const reply = await conversation.external(async () => {
        const result = await deps.repeat.setRepeat(tenant, arg.postNumber, value);
        if (result.ok) return t("posts-settings-saved", { postNo: arg.postNumber });
        if (Array.isArray(result.error)) {
          return result.error
            .map((code) => t(`posts-repeat-issue-${code.replaceAll("_", "-")}`))
            .join("\n");
        }
        return t(result.error.messageKey, errorParams(result.error));
      });
      await answer.reply(reply, { reply_markup: backKeyboard });
      return;
    }
  };
}
