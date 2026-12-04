import type { Composer } from "grammy";
import { GrammyError } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import { mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { ArchiveImportService } from "../services/archive-import-service.js";
import type { NotionImportService } from "../services/notion-import-service.js";
import { ARCHIVE_CONVERSATION } from "./archive-conversation.js";
import {
  NOTION_PAGE_CONVERSATION,
  NOTION_TOKEN_CONVERSATION,
  type NotionConversationArg,
} from "./notion-conversation.js";

const IMPORT_CALLBACK = /^im\|(\d+)\|(.+)$/;

function importKeyboard(ctx: BotContext): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: ctx.t("integrations-import-notion"), callback_data: "im|0|n" }],
      [{ text: ctx.t("integrations-import-archive"), callback_data: "im|0|a" }],
      mainMenuRow(ctx.t),
    ],
  };
}

async function editOrReply(ctx: BotContext, text: string, markup: InlineKeyboardMarkup) {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup: markup });
      return;
    } catch (error) {
      if (error instanceof GrammyError && /message is not modified/i.test(error.description))
        return;
      throw error;
    }
  }
  await ctx.reply(text, { reply_markup: markup });
}

export interface ImportMenuDeps {
  readonly notion: NotionImportService;
  readonly archive: ArchiveImportService;
  readonly channels: Pick<ChannelsApi, "hasAnyPermission">;
}

function conversationArg(ctx: BotContext): NotionConversationArg | null {
  if (!ctx.tenant) return null;
  return {
    locale: ctx.locale,
    tenantId: ctx.tenant.tenantId,
    botId: ctx.tenant.botId,
    actorTelegramId: ctx.tenant.actorTelegramId,
    role: ctx.tenant.role,
  };
}

/** Import menu with the Notion connect/link entry points. */
export function registerImportMenu(composer: Composer<BotContext>, deps: ImportMenuDeps): void {
  async function open(ctx: BotContext): Promise<void> {
    if (!ctx.tenant) return;
    await editOrReply(ctx, ctx.t("integrations-menu-import"), importKeyboard(ctx));
  }

  async function canCreate(ctx: BotContext): Promise<boolean> {
    if (!ctx.tenant) return false;
    return deps.channels.hasAnyPermission(ctx.tenant, "create");
  }

  composer.callbackQuery(IMPORT_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const arg = ctx.match[2] ?? "";
    if (arg === "m") {
      await ctx.answerCallbackQuery();
      await open(ctx);
      return;
    }
    if (arg === "cx") {
      await ctx.answerCallbackQuery({ text: ctx.t("common-cancelled") });
      ctx.log.debug({ screen: "import-menu", origin: "import-cancel" }, "integrations back");
      await open(ctx);
      return;
    }

    const senderMatch = /^s\.([0-4])$/.exec(arg);
    if (senderMatch) {
      const actorTenant = ctx.from ? { ...tenant, actorTelegramId: ctx.from.id } : tenant;
      const scan = await deps.archive.getOpenScan(actorTenant);
      if (!scan) {
        await ctx.answerCallbackQuery({
          text: ctx.t("integrations-archive-expired"),
          show_alert: true,
        });
        return;
      }
      const result = await deps.archive.chooseSender(
        actorTenant,
        scan.requestId,
        Number(senderMatch[1]),
      );
      if (!result.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t(result.error.messageKey, result.error.params as never),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery();
      return;
    }

    if (!(await canCreate(ctx))) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }

    if (arg === "a") {
      const data = conversationArg(ctx);
      if (!data) return;
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(ARCHIVE_CONVERSATION, data);
      return;
    }
    if (arg === "n") {
      const data = conversationArg(ctx);
      if (!data) return;
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(
        (await deps.notion.hasToken(tenant)) ? NOTION_PAGE_CONVERSATION : NOTION_TOKEN_CONVERSATION,
        data,
      );
      return;
    }
    if (arg === "nt") {
      const data = conversationArg(ctx);
      if (!data) return;
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(NOTION_TOKEN_CONVERSATION, data);
      return;
    }
    if (arg === "nd") {
      await deps.notion.removeToken(tenant);
      await ctx.answerCallbackQuery({ text: ctx.t("common-done") });
      await open(ctx);
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}

/** Main-menu import section visible to anyone who may create in at least one channel. */
export function importMenuSection(deps: ImportMenuDeps) {
  return {
    id: "import",
    order: 80,
    labelKey: "integrations-menu-import",
    callback: "im|0|m",
    async visible(ctx: BotContext) {
      if (!ctx.tenant) return false;
      return deps.channels.hasAnyPermission(ctx.tenant, "create");
    },
  } as const;
}
