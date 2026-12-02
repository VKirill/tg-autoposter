import type { Conversation } from "@grammyjs/conversations";
import type { Redis } from "ioredis";

import type { I18n, I18nParams } from "../../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../../infrastructure/logger/index.js";
import type {
  BotContext,
  BotConversationContext,
} from "../../../../infrastructure/telegram/index.js";
import type { TenantContext, TenantRole } from "../../../../shared/index.js";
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

/** `+2ч`, `-1д`, `30мин` → signed minutes; a bare number means hours. */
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
    await ctx.reply(t("posts-batch-shift-prompt"));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitFor("message:text");
      const text = answer.message.text.trim();
      if (text === "/cancel") {
        await answer.reply(t("posts-duration-cancelled"));
        return;
      }
      const delta = parseShiftMinutes(text);
      log.debug({ ok: delta !== null, attempt }, "batch shift input");
      if (delta === null) {
        await answer.reply(t("posts-duration-invalid"));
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
      await answer.reply(reply);
      return;
    }
    await ctx.reply(t("posts-duration-cancelled"));
  };
}
