import type { Conversation } from "@grammyjs/conversations";
import type { Redis } from "ioredis";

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
import { createBatchSelection } from "../../services/batch-selection.js";
import type { BatchResult, BatchService } from "../../services/batch-service.js";

export const BATCH_SHIFT_CONVERSATION = "posts-batch-shift";
const MAX_ATTEMPTS = 3;

export interface BatchShiftConversationArg {
  readonly channelNo: number;
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

/** `+2h`, `-1d`, `30min` → signed minutes; a bare number means hours. */
export function parseShiftMinutes(input: string): number | null {
  const match = /^\s*([+-]?)\s*(.+)$/.exec(input);
  if (!match) return null;
  const minutes = parseDurationMinutes(match[2] ?? "");
  if (minutes === null || minutes === 0) return null;
  return match[1] === "-" ? -minutes : minutes;
}

export interface BatchShiftDeps {
  readonly i18n: I18n;
  readonly batch: BatchService;
  readonly redis: Redis;
  readonly logger: Logger;
  resultText(t: (key: string, params?: I18nParams) => string, result: BatchResult): string;
  /** Redraws the batch page the shift dialog came from. */
  renderOrigin?(
    ctx: BotConversationContext,
    tenant: TenantContext,
    channelNo: number,
  ): Promise<void>;
}

/** Custom shift for the selected posts (up to 3 tries). */
export function createBatchShiftConversation(deps: BatchShiftDeps) {
  const log = deps.logger.child({ conversation: BATCH_SHIFT_CONVERSATION });
  return async function batchShiftConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: BatchShiftConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const tenant: TenantContext = {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    };
    const cancelData = encodeCallbackData("ba", arg.channelNo, "shx");
    const backKeyboard = {
      inline_keyboard: [backRow(t, encodeCallbackData("bm", arg.channelNo, "0"))],
    };
    const isDialogInput = (input: BotConversationContext): boolean =>
      input.message?.text !== undefined || input.callbackQuery?.data === cancelData;

    await ctx.reply(t("posts-batch-shift-prompt"), {
      reply_markup: { inline_keyboard: [cancelRow(t, cancelData)] },
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil(isDialogInput, {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await answer.answerCallbackQuery();
        answer.log.debug(
          { screen: "batch-shift", origin: `batch:${arg.channelNo}` },
          "posts dialog cancelled",
        );
        if (deps.renderOrigin) await deps.renderOrigin(answer, tenant, arg.channelNo);
        else await answer.reply(t("common-cancelled"), { reply_markup: backKeyboard });
        return;
      }
      const text = (answer.message?.text ?? "").trim();
      if (text === "/cancel") {
        return;
      }
      const delta = parseShiftMinutes(text);
      log.debug({ ok: delta !== null, attempt }, "batch shift input");
      if (delta === null) {
        await answer.reply(
          t("posts-duration-invalid"),
          attempt === MAX_ATTEMPTS ? { reply_markup: backKeyboard } : {},
        );
        continue;
      }
      // Replays store this value, so return plain text only.
      const reply = await conversation.external(async () => {
        const selection = createBatchSelection(deps.redis, tenant.botId, tenant.actorTelegramId);
        const selected = await selection.list();
        const result = await deps.batch.apply(tenant, selected, {
          kind: "shift",
          deltaMinutes: delta,
        });
        await selection.clear();
        return deps.resultText(t, result);
      });
      await answer.reply(reply, { reply_markup: backKeyboard });
      return;
    }
  };
}
