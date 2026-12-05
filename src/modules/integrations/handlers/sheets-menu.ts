import type { Conversation } from "@grammyjs/conversations";
import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import {
  answerStaleCallback,
  cancelRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import {
  encodeCallbackData,
  type DomainError,
  type TenantContext,
  type TenantRole,
} from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { FeedDetail } from "../models/schedule-window.js";
import type { SheetLinkRow } from "../schema.js";
import type { SheetsService } from "../services/sheets-service.js";
import { errorSnapshot } from "./conversation-errors.js";

export const SHEETS_CONNECT_CONVERSATION = "integrations-sheets-connect";
const SHEETS_CALLBACK = /^sh\|(\d+)\|(.+)$/;
const MAX_ATTEMPTS = 3;

function cb(shortId: number, arg: string): string {
  return encodeCallbackData("sh", shortId, arg);
}

function detailKey(detail: FeedDetail): string {
  if (detail === "type") return "integrations-sheets-detail-type";
  if (detail === "title") return "integrations-sheets-detail-title";
  return "integrations-sheets-detail-busy";
}

function detailOf(arg: string): FeedDetail | null {
  if (arg === "d.t") return "type";
  if (arg === "d.n") return "title";
  if (arg === "d.b") return "busy";
  return null;
}

async function editOrReply(
  ctx: BotContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
): Promise<void> {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup });
      return;
    } catch (error) {
      if (error instanceof GrammyError && /message is not modified/i.test(error.description))
        return;
      throw error;
    }
  }
  await ctx.reply(text, { reply_markup });
}

async function alertError(ctx: BotContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t(error.messageKey, error.params as never),
    show_alert: true,
  });
}

export interface SheetsMenuDeps {
  readonly sheets: SheetsService;
  readonly channels: Pick<
    ChannelsApi,
    "getChannel" | "getChannelByNumber" | "listChannelsWithPermission" | "hasAnyPermission"
  >;
  readonly i18n: I18n;
}

export interface SheetsConnectConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

function tools(i18n: I18n, arg: SheetsConnectConversationArg) {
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

/** Multi-step connect flow inside one conversation: link → scope → detail → verify/connect. */
export function createSheetsConnectConversation(deps: SheetsMenuDeps) {
  return async function sheetsConnectConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: SheetsConnectConversationArg,
  ): Promise<void> {
    const { t, tenant } = tools(deps.i18n, arg);
    const email = deps.sheets.serviceAccountEmail() ?? "";
    await ctx.reply(t("integrations-sheets-instructions", { email }), {
      reply_markup: { inline_keyboard: [cancelRow(t)] },
    });

    let spreadsheetInput: string | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && spreadsheetInput === null; attempt += 1) {
      const answer = await conversation.waitFor("message:text", {
        otherwise: answerStaleCallback,
      });
      const text = answer.message.text.trim();
      if (text === "/cancel") {
        return;
      }
      if (!deps.sheets.parseSpreadsheetId(text)) {
        await answer.reply(t("integrations-sheets-bad-link"));
        continue;
      }
      spreadsheetInput = text;
    }
    if (spreadsheetInput === null) return;

    const channels = await conversation.external(() =>
      deps.channels.listChannelsWithPermission(tenant, "manage_channel"),
    );
    const scopeRows: InlineKeyboardButton[][] = [
      [{ text: t("integrations-sheets-scope-all"), callback_data: cb(0, "c.all") }],
      ...channels.map((channel) => [
        { text: channel.title, callback_data: cb(0, `c.${channel.number}`) },
      ]),
    ];
    scopeRows.push(cancelRow(t));
    await ctx.reply(t("integrations-sheets-scope"), {
      reply_markup: { inline_keyboard: scopeRows },
    });

    let channelId: string | null | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && channelId === undefined; attempt += 1) {
      const choice = await conversation.waitForCallbackQuery(/^sh\|0\|c\./, {
        otherwise: answerStaleCallback,
      });
      await choice.answerCallbackQuery();
      const data = choice.callbackQuery.data ?? "";
      if (data === cb(0, "c.all")) {
        channelId = null;
        break;
      }
      const channelNo = Number(data.slice(cb(0, "c.").length));
      const channel = await conversation.external(() =>
        deps.channels.getChannelByNumber(tenant, channelNo),
      );
      if (channel) channelId = channel.id;
    }
    if (channelId === undefined) return;

    const details: InlineKeyboardButton[][] = [
      [
        { text: t(detailKey("busy")), callback_data: cb(0, "d.b") },
        { text: t(detailKey("type")), callback_data: cb(0, "d.t") },
        { text: t(detailKey("title")), callback_data: cb(0, "d.n") },
      ],
    ];
    details.push(cancelRow(t));
    await ctx.reply(t("integrations-sheets-detail"), {
      reply_markup: { inline_keyboard: details },
    });
    let detail: FeedDetail | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && detail === null; attempt += 1) {
      const choice = await conversation.waitForCallbackQuery(/^sh\|0\|d\.[btn]$/, {
        otherwise: answerStaleCallback,
      });
      await choice.answerCallbackQuery();
      detail = detailOf((choice.callbackQuery.data ?? "").split("|")[2] ?? "");
    }
    if (detail === null) return;

    const result = await conversation.external(async () => {
      const connectResult = await deps.sheets.connect(tenant, {
        spreadsheetInput,
        channelId,
        detail,
      });
      return connectResult.ok
        ? connectResult
        : { ...connectResult, error: errorSnapshot(connectResult.error) };
    });
    if (!result.ok) {
      await ctx.reply(t(result.error.messageKey, result.error.params as never));
      return;
    }
    await ctx.reply(t("integrations-sheets-connected", { title: result.value.spreadsheetTitle }));
  };
}

async function scopeTitle(
  deps: SheetsMenuDeps,
  tenant: TenantContext,
  link: SheetLinkRow,
  fallback: string,
): Promise<string> {
  if (!link.channelId) return fallback;
  return (await deps.channels.getChannel(tenant, link.channelId))?.title ?? fallback;
}

async function renderList(
  ctx: BotContext,
  deps: SheetsMenuDeps,
  tenant: TenantContext,
): Promise<void> {
  const links = await deps.sheets.list(tenant);
  const rows: InlineKeyboardButton[][] = [];
  const lines: string[] = [];
  for (const link of links) {
    const scope = await scopeTitle(deps, tenant, link, ctx.t("integrations-sheets-scope-all"));
    const state = link.lastError
      ? `⚠️ ${link.lastError}`
      : link.lastSyncedAt
        ? `✅ ${DateTime.fromJSDate(link.lastSyncedAt).toFormat("dd.MM.yyyy HH:mm")}`
        : "—";
    lines.push(`📊 ${link.spreadsheetTitle} · ${scope} · ${state}`);
    rows.push([
      { text: ctx.t("integrations-sheets-sync-now"), callback_data: cb(link.number, "s") },
      { text: ctx.t("integrations-sheets-delete"), callback_data: cb(link.number, "x") },
    ]);
    rows.push([
      {
        text: `${link.detail === "busy" ? "✅ " : ""}${ctx.t(detailKey("busy"))}`,
        callback_data: cb(link.number, "d.b"),
      },
      {
        text: `${link.detail === "type" ? "✅ " : ""}${ctx.t(detailKey("type"))}`,
        callback_data: cb(link.number, "d.t"),
      },
      {
        text: `${link.detail === "title" ? "✅ " : ""}${ctx.t(detailKey("title"))}`,
        callback_data: cb(link.number, "d.n"),
      },
    ]);
  }
  rows.push([{ text: "＋", callback_data: cb(0, "n") }]);
  rows.push(mainMenuRow(ctx.t));
  const text = [ctx.t("integrations-menu-sheets"), ...lines].join("\n");
  await editOrReply(ctx, text, { inline_keyboard: rows });
}

/** `/sheets`, the main-menu section and `sh|<n>|<arg>` callback management. */
export function registerSheetsMenu(composer: Composer<BotContext>, deps: SheetsMenuDeps): void {
  async function open(ctx: BotContext): Promise<void> {
    if (!ctx.tenant) return;
    if (!deps.sheets.isEnabled()) {
      await ctx.reply(ctx.t("integrations-sheets-disabled"), {
        reply_markup: { inline_keyboard: [mainMenuRow(ctx.t)] },
      });
      return;
    }
    await renderList(ctx, deps, ctx.tenant);
  }

  composer.chatType("private").command("sheets", open);

  composer.callbackQuery(SHEETS_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    if (!deps.sheets.isEnabled()) {
      await ctx.answerCallbackQuery({
        text: ctx.t("integrations-sheets-disabled"),
        show_alert: true,
      });
      return;
    }
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";

    if (number === 0 && arg === "l") {
      await ctx.answerCallbackQuery();
      await renderList(ctx, deps, tenant);
      return;
    }
    if (number === 0 && arg === "n") {
      const allowed = await deps.channels.hasAnyPermission(tenant, "manage_channel");
      if (!allowed && tenant.role !== "owner" && tenant.role !== "admin") {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
        return;
      }
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(SHEETS_CONNECT_CONVERSATION, {
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      } satisfies SheetsConnectConversationArg);
      return;
    }

    if (arg === "s") {
      const result = await deps.sheets.syncNow(tenant, number);
      if (!result.ok) return alertError(ctx, result.error);
      await ctx.answerCallbackQuery({ text: ctx.t("integrations-sheets-sync-now") });
      await renderList(ctx, deps, tenant);
      return;
    }

    const detail = detailOf(arg);
    if (detail && number > 0) {
      const result = await deps.sheets.setDetail(tenant, number, detail);
      if (!result.ok) return alertError(ctx, result.error);
      await ctx.answerCallbackQuery({
        text: ctx.t("integrations-sheets-detail-change", { detail: ctx.t(detailKey(detail)) }),
      });
      await renderList(ctx, deps, tenant);
      return;
    }

    if (arg === "x") {
      const link = (await deps.sheets.list(tenant)).find((item) => item.number === number);
      if (!link) {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-not-found"), show_alert: true });
        return;
      }
      await ctx.answerCallbackQuery();
      await editOrReply(
        ctx,
        ctx.t("integrations-sheets-delete-confirm", { title: link.spreadsheetTitle }),
        {
          inline_keyboard: [
            [
              { text: ctx.t("integrations-sheets-delete"), callback_data: cb(number, "X") },
              { text: ctx.t("common-btn-cancel"), callback_data: cb(0, "l") },
            ],
          ],
        },
      );
      return;
    }

    if (arg === "X") {
      const result = await deps.sheets.remove(tenant, number);
      if (!result.ok) return alertError(ctx, result.error);
      await ctx.answerCallbackQuery();
      await renderList(ctx, deps, tenant);
      return;
    }

    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}

/** Main-menu section shown only when Sheets is configured and the user can manage a channel. */
export function sheetsMenuSection(deps: SheetsMenuDeps) {
  return {
    id: "sheets",
    order: 85,
    labelKey: "integrations-menu-sheets",
    callback: cb(0, "l"),
    async visible(ctx: BotContext) {
      if (!deps.sheets.isEnabled() || !ctx.tenant) return false;
      if (ctx.tenant.role === "owner" || ctx.tenant.role === "admin") return true;
      return deps.channels.hasAnyPermission(ctx.tenant, "manage_channel");
    },
  } as const;
}
