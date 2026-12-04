import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  cancelRow,
  describeTelegramError,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import type { TenantContext, TenantRole } from "../../../shared/index.js";
import type { NotionImportService } from "../services/notion-import-service.js";
import { errorSnapshot } from "./conversation-errors.js";

export const NOTION_TOKEN_CONVERSATION = "integrations-notion-token";
export const NOTION_PAGE_CONVERSATION = "integrations-notion-page";
const MAX_ATTEMPTS = 3;

/** Plain serializable data: conversations replay after every awaited update. */
export interface NotionConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface NotionConversationDeps {
  readonly notion: NotionImportService;
  readonly i18n: I18n;
  readonly logger: Logger;
}

type Translate = (key: string, params?: I18nParams) => string;
type ActiveConversation = Conversation<BotContext, BotConversationContext>;

function tools(i18n: I18n, arg: NotionConversationArg) {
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
  return { inline_keyboard: [cancelRow(t)] };
}

function pageKeyboard(t: Translate): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: t("integrations-notion-replace-token"), callback_data: "im|0|nt" }],
      [{ text: t("integrations-notion-delete-token"), callback_data: "im|0|nd" }],
      cancelRow(t),
    ],
  };
}

/** Captures one token message. Deleting that message is the first visible action. */
async function captureToken(
  conversation: ActiveConversation,
  deps: NotionConversationDeps,
  tenant: TenantContext,
  t: Translate,
): Promise<boolean> {
  const log = deps.logger.child({ conversation: NOTION_TOKEN_CONVERSATION });
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const answer = await conversation.waitFor("message:text", {
      otherwise: answerStaleCallback,
    });
    const token = answer.message.text.trim();
    if (token === "/cancel") {
      return false;
    }

    let deleted = false;
    try {
      await answer.deleteMessage();
      deleted = true;
    } catch (error) {
      log.warn(
        {
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          telegramUserId: tenant.actorTelegramId,
          telegram: describeTelegramError(error),
        },
        "notion token message not deleted",
      );
    }
    if (!deleted) await answer.reply(t("integrations-notion-token-not-deleted"));

    const error = await conversation.external(async () => {
      const result = await deps.notion.saveToken(tenant, token);
      return result.ok ? null : errorSnapshot(result.error);
    });
    if (error) {
      await answer.reply(t(error.messageKey, error.params as never));
      continue;
    }
    await answer.reply(t("integrations-notion-token-saved"));
    return true;
  }
  return false;
}

async function promptForPage(
  reply: (text: string, options: { reply_markup: InlineKeyboardMarkup }) => Promise<unknown>,
  t: Translate,
): Promise<void> {
  await reply(t("integrations-notion-page-prompt"), { reply_markup: pageKeyboard(t) });
}

/**
 * Waits for either a page link or one of the token buttons shown in the prompt.
 * Button clicks must stay inside the conversation: non-matching updates are otherwise skipped.
 */
async function waitForPageAndImport(
  conversation: ActiveConversation,
  deps: NotionConversationDeps,
  tenant: TenantContext,
  t: Translate,
): Promise<void> {
  let badLinks = 0;
  while (badLinks < MAX_ATTEMPTS) {
    const answer = await conversation.wait();

    const callback = answer.callbackQuery;
    if (callback) {
      const data = callback.data ?? "";
      if (data === "im|0|nd") {
        await conversation.external(() => deps.notion.removeToken(tenant));
        await answer.answerCallbackQuery({ text: t("common-done") });
        await answer.reply(t("integrations-notion-token-missing"));
        return;
      }
      if (data === "im|0|nt") {
        await answer.answerCallbackQuery();
        await answer.reply(t("integrations-notion-instructions"), {
          reply_markup: cancelKeyboard(t),
        });
        if (!(await captureToken(conversation, deps, tenant, t))) return;
        await promptForPage((text, options) => answer.reply(text, options), t);
        continue;
      }
      await answer.answerCallbackQuery({ text: t("common-dialog-active") });
      continue;
    }

    const input = answer.message?.text?.trim() ?? "";
    if (input === "/cancel") {
      return;
    }
    const error = await conversation.external(async () => {
      const result = await deps.notion.requestImport(tenant, input);
      return result.ok ? null : errorSnapshot(result.error);
    });
    if (!error) return;
    await answer.reply(t(error.messageKey, error.params as never));
    if (error.code !== "notion_bad_link") return;
    badLinks += 1;
  }
}

/** Direct page-link flow for a user whose Notion token is already saved. */
export function createNotionPageConversation(deps: NotionConversationDeps) {
  return async function notionPageConversation(
    conversation: ActiveConversation,
    ctx: BotConversationContext,
    arg: NotionConversationArg,
  ): Promise<void> {
    const { t, tenant } = tools(deps.i18n, arg);
    await promptForPage((text, options) => ctx.reply(text, options), t);
    await waitForPageAndImport(conversation, deps, tenant, t);
  };
}

/** Token capture flow: delete the secret message first, verify and encrypt it outside the replay. */
export function createNotionTokenConversation(deps: NotionConversationDeps) {
  return async function notionTokenConversation(
    conversation: ActiveConversation,
    ctx: BotConversationContext,
    arg: NotionConversationArg,
  ): Promise<void> {
    const { t, tenant } = tools(deps.i18n, arg);
    await ctx.reply(t("integrations-notion-instructions"), {
      reply_markup: cancelKeyboard(t),
    });
    if (!(await captureToken(conversation, deps, tenant, t))) return;
    await promptForPage((text, options) => ctx.reply(text, options), t);
    await waitForPageAndImport(conversation, deps, tenant, t);
  };
}
