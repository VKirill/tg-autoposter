import type { Conversation } from "@grammyjs/conversations";
import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext, type TenantRole } from "../../../shared/index.js";
import { isValidInn } from "../models/inn.js";
import { formatMoney } from "../models/money.js";
import type { AdvertiserField, AdvertiserService } from "../services/advertiser-service.js";
import type { AdvertiserReportService } from "../services/advertiser-report-service.js";

export const ADVERTISER_CREATE_CONVERSATION = "analytics-advertiser-create";
export const ADVERTISER_EDIT_CONVERSATION = "analytics-advertiser-edit";

const AV_CALLBACK = /^av\|(\d+)\|(.+)$/;
const AV_CANCEL = "av|0|cx";

interface ActorArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export type AdvertiserCreateConversationArg = ActorArg;

export interface AdvertiserEditConversationArg extends ActorArg {
  readonly advertiserNo: number;
  readonly field: AdvertiserField;
}

export interface AdvertisersMenuDeps {
  readonly advertisers: AdvertiserService;
  readonly advertiserReports?: AdvertiserReportService;
  readonly i18n: I18n;
  readonly logger: Logger;
}

type T = (key: string, params?: I18nParams) => string;

function actorOf(arg: ActorArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

function cb(shortId: number, arg: string): string {
  return encodeCallbackData("av", shortId, arg);
}

function cancelButton(t: T): InlineKeyboardButton {
  return { text: t("common-btn-cancel"), callback_data: AV_CANCEL };
}

async function showMenu(
  ctx: BotContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
): Promise<void> {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup });
      return;
    } catch {
      // Send a fresh message when the old one cannot be edited.
    }
  }
  await ctx.reply(text, { reply_markup });
}

function money(minor: number, currency: string, locale: string): string {
  return formatMoney(minor, currency, locale);
}

function fieldPrompt(t: T, field: AdvertiserField): string {
  switch (field) {
    case "name":
      return t("analytics-ask-adv-name");
    case "legalName":
      return t("analytics-ask-adv-legal");
    case "inn":
      return t("analytics-ask-adv-inn");
    case "contact":
      return t("analytics-ask-adv-contact");
    case "notes":
      return t("analytics-ask-adv-notes");
  }
}

function isWizardUpdate(ctx: BotConversationContext): boolean {
  const data = ctx.callbackQuery?.data;
  return ctx.message !== undefined || (typeof data === "string" && data.startsWith("av|0|"));
}

async function askText(
  conversation: Conversation<BotContext, BotConversationContext>,
  ctx: BotConversationContext,
  t: T,
  prompt: string,
  options: { allowSkip: boolean; allowClear?: boolean },
): Promise<string | null | "cancel" | "cancel-command"> {
  const extra: InlineKeyboardButton[] = [];
  if (options.allowSkip) extra.push({ text: t("analytics-btn-skip"), callback_data: cb(0, "sk") });
  if (options.allowClear)
    extra.push({ text: t("analytics-btn-clear"), callback_data: cb(0, "cl") });
  extra.push(cancelButton(t));
  await ctx.reply(prompt, { reply_markup: { inline_keyboard: [extra] } });
  for (;;) {
    const input = await conversation.waitUntil(isWizardUpdate, {
      otherwise: answerStaleCallback,
    });
    const data = input.callbackQuery?.data;
    if (input.callbackQuery) await input.answerCallbackQuery();
    if (input.message?.text === "/cancel") return "cancel-command";
    if (data === AV_CANCEL) return "cancel";
    if (options.allowSkip && data === cb(0, "sk")) return null;
    if (options.allowClear && data === cb(0, "cl")) return null;
    const text = input.message?.text?.trim();
    if (text) return text;
  }
}

/** Creates one advertiser through the same validated service as the deal wizard. */
export function createAdvertiserCreateConversation(deps: AdvertisersMenuDeps) {
  return async function advertiserCreateConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: AdvertiserCreateConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t: T = (key, params) => deps.i18n.t(locale, key, params);
    const tenant = actorOf(arg);
    const cancelMarkup = { inline_keyboard: [backRow(t, cb(0, "pg.0"))] };
    const finishCancel = () => cancel(ctx, t, cancelMarkup, "advertiser-create", "advertiser-list");
    const name = await askText(conversation, ctx, t, t("analytics-ask-adv-name"), {
      allowSkip: false,
    });
    if (name === "cancel-command") return;
    if (name === "cancel" || name === null) return finishCancel();
    const legalName = await askText(conversation, ctx, t, t("analytics-ask-adv-legal"), {
      allowSkip: true,
    });
    if (legalName === "cancel-command") return;
    if (legalName === "cancel") return finishCancel();
    let inn: string | null = null;
    for (;;) {
      const answer = await askText(conversation, ctx, t, t("analytics-ask-adv-inn"), {
        allowSkip: true,
      });
      if (answer === "cancel-command") return;
      if (answer === "cancel") return finishCancel();
      if (answer === null || isValidInn(answer)) {
        inn = answer;
        break;
      }
      await ctx.reply(t("analytics-inn-invalid"));
    }
    const contact = await askText(conversation, ctx, t, t("analytics-ask-adv-contact"), {
      allowSkip: true,
    });
    if (contact === "cancel-command") return;
    if (contact === "cancel") return finishCancel();
    const result = await conversation.external(() =>
      deps.advertisers.create(tenant, { name, legalName, inn, contact }),
    );
    if (!result.ok) {
      await ctx.reply(t(result.error.messageKey, result.error.params as never));
      return;
    }
    await ctx.reply(t("common-done"));
  };
}

async function cancel(
  ctx: BotConversationContext,
  t: T,
  reply_markup: InlineKeyboardMarkup,
  screen: string,
  origin: string,
): Promise<void> {
  ctx.log.debug({ screen, origin }, "analytics dialog cancelled");
  await ctx.reply(t("common-cancelled"), { reply_markup });
}

/** Edits one advertiser field; optional fields can be cleared with `av|0|cl`. */
export function createAdvertiserEditConversation(deps: AdvertisersMenuDeps) {
  return async function advertiserEditConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: AdvertiserEditConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t: T = (key, params) => deps.i18n.t(locale, key, params);
    const tenant = actorOf(arg);
    const finishCancel = () =>
      cancel(
        ctx,
        t,
        { inline_keyboard: [backRow(t, cb(arg.advertiserNo, "o"))] },
        "advertiser-edit",
        `advertiser:${arg.advertiserNo}`,
      );
    for (;;) {
      const answer = await askText(conversation, ctx, t, fieldPrompt(t, arg.field), {
        allowSkip: false,
        allowClear: arg.field !== "name",
      });
      if (answer === "cancel-command") return;
      if (answer === "cancel") return finishCancel();
      const result = await conversation.external(() =>
        deps.advertisers.update(tenant, arg.advertiserNo, arg.field, answer),
      );
      if (!result.ok) {
        await ctx.reply(t(result.error.messageKey, result.error.params as never));
        if (result.error.code === "ad_inn_invalid" || result.error.code === "advertiser_invalid") {
          continue;
        }
        return;
      }
      await ctx.reply(t("common-done"));
      return;
    }
  };
}

/** `/advertisers`: tenant-wide advertiser list, cards, edit and delete. */
export function registerAdvertisersMenu(
  composer: Composer<BotContext>,
  deps: AdvertisersMenuDeps,
): void {
  const { advertisers } = deps;

  async function renderList(ctx: BotContext, tenant: TenantContext, page: number): Promise<void> {
    const result = await advertisers.listPage(tenant, page);
    if (!result.ok) {
      await showMenu(ctx, ctx.t(result.error.messageKey, result.error.params as never), {
        inline_keyboard: [mainMenuRow(ctx.t)],
      });
      return;
    }
    const list = result.value;
    const rows: InlineKeyboardButton[][] = list.items.map((item) => [
      {
        text: ctx
          .t("analytics-advertiser-line", {
            name: item.advertiser.name,
            deals: item.totals.deals,
            paid: money(item.totals.paidMinor, "RUB", ctx.locale),
            unpaid: money(item.totals.unpaidMinor, "RUB", ctx.locale),
          })
          .slice(0, 60),
        callback_data: cb(item.advertiser.number, "o"),
      },
    ]);
    const paging: InlineKeyboardButton[] = [];
    if (list.page > 0) paging.push({ text: "‹", callback_data: cb(0, `pg.${list.page - 1}`) });
    if (list.page < list.pages - 1) {
      paging.push({ text: "›", callback_data: cb(0, `pg.${list.page + 1}`) });
    }
    if (paging.length > 0) rows.push(paging);
    rows.push([{ text: ctx.t("analytics-btn-new"), callback_data: cb(0, "n") }]);
    rows.push([
      { text: ctx.t("analytics-btn-marking"), callback_data: encodeCallbackData("mk", 0, "l") },
    ]);
    rows.push(mainMenuRow(ctx.t));
    const text =
      list.total === 0
        ? `${ctx.t("analytics-advertisers-title", { count: 0 })}\n${ctx.t("analytics-advertisers-empty")}`
        : ctx.t("analytics-advertisers-title", { count: list.total });
    await showMenu(ctx, text, { inline_keyboard: rows });
  }

  async function renderCard(
    ctx: BotContext,
    tenant: TenantContext,
    advertiserNo: number,
  ): Promise<void> {
    const result = await advertisers.card(tenant, advertiserNo);
    if (!result.ok) {
      await showMenu(ctx, ctx.t(result.error.messageKey, result.error.params as never), {
        inline_keyboard: [backRow(ctx.t, cb(0, "pg.0"))],
      });
      return;
    }
    const { advertiser, totals, deals } = result.value;
    const empty = "—";
    const lines = [
      ctx.t("analytics-advertiser-card", {
        name: advertiser.name,
        legal: advertiser.legalName ?? empty,
        inn: advertiser.inn ?? empty,
        contact: advertiser.contact ?? empty,
        notes: advertiser.notes ?? empty,
        deals: totals.deals,
        paid: money(totals.paidMinor, "RUB", ctx.locale),
        unpaid: money(totals.unpaidMinor, "RUB", ctx.locale),
      }),
    ];
    for (const deal of deals) {
      if (deal.postNumber === null) continue;
      const date = deal.publishedAt
        ? DateTime.fromJSDate(deal.publishedAt, { zone: deal.timezone })
            .setLocale(ctx.locale)
            .toFormat("d.L.yyyy HH:mm")
        : "—";
      lines.push(
        ctx.t("analytics-advertiser-deal-line", {
          postNo: deal.postNumber,
          date,
          price: money(deal.priceMinor, deal.currency, ctx.locale),
          paidMark: deal.paid ? "✅" : "—",
        }),
      );
    }
    const edit = (field: AdvertiserField, key: string) => ({
      text: ctx.t(key),
      callback_data: cb(advertiserNo, `e.${field}`),
    });
    await showMenu(ctx, lines.join("\n"), {
      inline_keyboard: [
        [edit("name", "analytics-btn-adv-name"), edit("legalName", "analytics-btn-adv-legal")],
        [edit("inn", "analytics-btn-adv-inn"), edit("contact", "analytics-btn-adv-contact")],
        [edit("notes", "analytics-btn-adv-notes")],
        ...deals
          .filter((deal) => deal.postNumber !== null && deal.publishedAt !== null)
          .map((deal) => [
            {
              text: ctx.t("analytics-btn-advertiser-report-post", {
                postNo: deal.postNumber as number,
              }),
              callback_data: cb(deal.postNumber as number, "r"),
            },
          ]),
        [{ text: ctx.t("analytics-btn-adv-delete"), callback_data: cb(advertiserNo, "d") }],
        [{ text: ctx.t("common-btn-back"), callback_data: cb(0, "pg.0") }],
      ],
    });
  }

  function argOf(ctx: BotContext, tenant: TenantContext): ActorArg {
    return {
      locale: ctx.locale,
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      actorTelegramId: tenant.actorTelegramId,
      role: tenant.role,
    };
  }

  composer.chatType("private").command("advertisers", async (ctx) => {
    if (!ctx.tenant) return;
    await renderList(ctx, ctx.tenant, 0);
  });

  composer.callbackQuery(AV_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const action = ctx.match[2] ?? "";
    const page = /^pg\.(\d+)$/.exec(action);
    if (number === 0 && page) {
      await ctx.answerCallbackQuery();
      ctx.log.debug(
        { screen: "advertiser-list", origin: "advertisers-navigation" },
        "analytics back",
      );
      await renderList(ctx, tenant, Number(page[1]));
      return;
    }
    if (number === 0 && action === "n") {
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(ADVERTISER_CREATE_CONVERSATION, argOf(ctx, tenant));
      return;
    }
    if (number === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    if (action === "r" && deps.advertiserReports) {
      const result = await deps.advertiserReports.send(tenant, number, ctx.locale, async (text) => {
        await ctx.reply(text, { link_preview_options: { is_disabled: true } });
      });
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
    if (action === "o") {
      await ctx.answerCallbackQuery();
      await renderCard(ctx, tenant, number);
      return;
    }
    const edit = /^e\.(name|legalName|inn|contact|notes)$/.exec(action);
    if (edit) {
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(ADVERTISER_EDIT_CONVERSATION, {
        ...argOf(ctx, tenant),
        advertiserNo: number,
        field: edit[1] as AdvertiserField,
      });
      return;
    }
    if (action === "d") {
      await ctx.answerCallbackQuery();
      await showMenu(ctx, ctx.t("analytics-advertiser-delete-confirm"), {
        inline_keyboard: [
          [
            { text: ctx.t("common-btn-yes"), callback_data: cb(number, "dy") },
            { text: ctx.t("common-btn-no"), callback_data: cb(number, "o") },
          ],
        ],
      });
      return;
    }
    if (action === "dy") {
      const result = await advertisers.remove(tenant, number);
      if (!result.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t(result.error.messageKey, result.error.params as never),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("common-done") });
      await renderList(ctx, tenant, 0);
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
