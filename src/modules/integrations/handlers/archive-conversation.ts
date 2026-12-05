import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import {
  backRow,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import type { TenantContext, TenantRole } from "../../../shared/index.js";
import type { ArchiveImportService } from "../services/archive-import-service.js";
import { errorSnapshot } from "./conversation-errors.js";

export const ARCHIVE_CONVERSATION = "integrations-archive";
export const ARCHIVE_CANCEL_CALLBACK = "im|0|cx";

export interface ArchiveConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface ArchiveConversationDeps {
  readonly archive: ArchiveImportService;
  readonly i18n: I18n;
}

type Translate = (key: string, params?: I18nParams) => string;

function tools(i18n: I18n, arg: ArchiveConversationArg) {
  const locale = i18n.locales.find((candidate) => candidate === arg.locale) ?? i18n.defaultLocale;
  return {
    t: (key: string, params?: I18nParams) => i18n.t(locale, key, params),
    tenant: {
      tenantId: arg.tenantId,
      botId: arg.botId,
      actorTelegramId: arg.actorTelegramId,
      role: arg.role,
    } satisfies TenantContext,
  };
}

function cancelKeyboard(t: Translate): InlineKeyboardMarkup {
  return { inline_keyboard: [cancelRow(t, ARCHIVE_CANCEL_CALLBACK)] };
}

function backKeyboard(t: Translate): InlineKeyboardMarkup {
  return { inline_keyboard: [backRow(t, "im|0|m")] };
}

/** Waits for one exported `result.json` document and hands it to the archive service. */
export function createArchiveConversation(deps: ArchiveConversationDeps) {
  return async function archiveConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: ArchiveConversationArg,
  ): Promise<void> {
    const { t, tenant } = tools(deps.i18n, arg);
    await ctx.reply(t("integrations-archive-instructions"), {
      reply_markup: cancelKeyboard(t),
    });

    let repeated = false;
    for (;;) {
      const input = await conversation.wait();
      const callback = input.callbackQuery?.data ?? "";
      if (callback === ARCHIVE_CANCEL_CALLBACK) {
        await input.answerCallbackQuery();
        input.log.debug(
          { screen: "archive-upload", origin: "import-menu" },
          "integrations dialog cancelled",
        );
        await input.reply(t("common-cancelled"), { reply_markup: backKeyboard(t) });
        return;
      }
      if (input.callbackQuery) {
        await input.answerCallbackQuery({ text: t("common-dialog-active") });
        continue;
      }
      if (input.message?.text === "/cancel") {
        return;
      }

      const document = input.message?.document;
      if (!document) {
        if (repeated) {
          await input.reply(t("integrations-archive-not-json"));
          return;
        }
        repeated = true;
        await input.reply(t("integrations-archive-instructions"), {
          reply_markup: cancelKeyboard(t),
        });
        continue;
      }

      const result = await conversation.external(async () => {
        const acceptResult = await deps.archive.acceptDocument(tenant, document);
        return acceptResult.ok
          ? acceptResult
          : { ...acceptResult, error: errorSnapshot(acceptResult.error) };
      });
      if (!result.ok) {
        await input.reply(t(result.error.messageKey, result.error.params as never));
      }
      return;
    }
  };
}
