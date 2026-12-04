import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext, type TenantRole } from "../../../shared/index.js";
import { renderAdLabel } from "../models/ad-label.js";
import { isValidInn } from "../models/inn.js";
import { formatMoney, parseRubles } from "../models/money.js";
import type { AdDealService } from "../services/ad-deal-service.js";
import type { AdvertiserService } from "../services/advertiser-service.js";

export const AD_DEAL_CONVERSATION = "analytics-ad-deal";
export const AD_CANCEL = "ad|0|cx";

export type AdDealStep = "price" | "advertiser" | "erid";

export interface AdDealConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
  readonly postId: string;
  readonly postNo: number;
  /** Absent: the full price → advertiser → erid flow. */
  readonly step?: AdDealStep;
}

export interface AdDealConversationDeps {
  readonly i18n: I18n;
  readonly deals: AdDealService;
  readonly advertisers: AdvertiserService;
  readonly logger: Logger;
}

type T = (key: string, params?: I18nParams) => string;

function actorOf(arg: AdDealConversationArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

function convoCb(arg: string): string {
  return encodeCallbackData("ad", 0, arg);
}

function cancelButton(t: T): InlineKeyboardButton {
  return { text: t("common-btn-cancel"), callback_data: AD_CANCEL };
}

export function dealKeyboard(t: T, postNo: number): InlineKeyboardMarkup {
  const cb = (arg: string) => encodeCallbackData("ad", postNo, arg);
  return {
    inline_keyboard: [
      [
        { text: t("analytics-btn-price"), callback_data: cb("ep") },
        { text: t("analytics-btn-advertiser"), callback_data: cb("ea") },
      ],
      [
        { text: t("analytics-btn-erid"), callback_data: cb("ee") },
        { text: t("analytics-btn-label"), callback_data: cb("l") },
      ],
      [
        {
          text: t("analytics-btn-advertiser-report"),
          callback_data: encodeCallbackData("av", postNo, "r"),
        },
      ],
      [{ text: t("common-btn-back"), callback_data: encodeCallbackData("p", postNo, "card") }],
    ],
  };
}

function dealBackKeyboard(t: T, postNo: number): InlineKeyboardMarkup {
  return { inline_keyboard: [backRow(t, encodeCallbackData("ad", postNo, "d"))] };
}

function isWizardUpdate(ctx: BotConversationContext): boolean {
  const data = ctx.callbackQuery?.data;
  return ctx.message !== undefined || (typeof data === "string" && data.startsWith("ad|0|"));
}

function promptKeyboard(t: T, extra: readonly InlineKeyboardButton[] = []): InlineKeyboardMarkup {
  return { inline_keyboard: [extra.length > 0 ? [...extra, cancelButton(t)] : [cancelButton(t)]] };
}

/** Price → advertiser → erid wizard for one ad post; every write is externalized. */
export function createAdDealConversation(deps: AdDealConversationDeps) {
  const log = deps.logger.child({ conversation: AD_DEAL_CONVERSATION });
  return async function adDealConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: AdDealConversationArg,
  ): Promise<void> {
    const locale = (deps.i18n.locales.find((l) => l === arg.locale) ??
      deps.i18n.defaultLocale) as Locale;
    const t: T = (key, params) => deps.i18n.t(locale, key, params);
    const tenant = actorOf(arg);
    const waitWizard = () =>
      conversation.waitUntil(isWizardUpdate, { otherwise: answerStaleCallback });

    async function stop(
      options: {
        readonly reply?: boolean;
        readonly cancelled?: boolean;
        readonly screen?: string;
      } = {},
    ): Promise<false> {
      if (options.cancelled) {
        ctx.log.debug(
          { screen: options.screen ?? "ad-deal", origin: `post:${arg.postNo}` },
          "analytics dialog cancelled",
        );
      }
      if (options.reply !== false) {
        await ctx.reply(t("analytics-ad-cancelled"), {
          reply_markup: dealBackKeyboard(t, arg.postNo),
        });
      }
      return false;
    }

    async function answerCb(input: BotConversationContext): Promise<void> {
      if (input.callbackQuery) await input.answerCallbackQuery();
    }

    async function priceStep(): Promise<boolean> {
      await ctx.reply(t("analytics-ad-ask-price"), {
        reply_markup: promptKeyboard(t, [
          { text: t("analytics-ad-no-price"), callback_data: convoCb("np") },
        ]),
      });
      let invalid = 0;
      for (;;) {
        const input = await waitWizard();
        const data = input.callbackQuery?.data;
        if (input.message?.text === "/cancel") {
          await answerCb(input);
          return stop({ reply: false });
        }
        if (data === AD_CANCEL) {
          await answerCb(input);
          return stop({ cancelled: true, screen: "price" });
        }
        if (data === convoCb("np")) {
          await answerCb(input);
          const saved = await conversation.external(() =>
            deps.deals.setPrice(tenant, arg.postNo, 0),
          );
          if (!saved.ok) {
            await input.reply(t(saved.error.messageKey, saved.error.params as never));
            return false;
          }
          return true;
        }
        const text = input.message?.text?.trim();
        if (!text) {
          await answerCb(input);
          continue;
        }
        const price = parseRubles(text);
        if (price === null) {
          invalid += 1;
          await input.reply(t("analytics-ad-price-invalid"));
          if (invalid >= 3) return stop();
          continue;
        }
        const saved = await conversation.external(() =>
          deps.deals.setPrice(tenant, arg.postNo, price),
        );
        if (!saved.ok) {
          await input.reply(t(saved.error.messageKey, saved.error.params as never));
          return false;
        }
        return true;
      }
    }

    async function askText(
      prompt: string,
      allowSkip: boolean,
    ): Promise<string | null | "cancel" | "cancel-command"> {
      await ctx.reply(prompt, {
        reply_markup: promptKeyboard(
          t,
          allowSkip ? [{ text: t("analytics-btn-skip"), callback_data: convoCb("sk") }] : [],
        ),
      });
      for (;;) {
        const input = await waitWizard();
        const data = input.callbackQuery?.data;
        if (input.message?.text === "/cancel") {
          await answerCb(input);
          return "cancel-command";
        }
        if (data === AD_CANCEL) {
          await answerCb(input);
          return "cancel";
        }
        if (allowSkip && data === convoCb("sk")) {
          await answerCb(input);
          return null;
        }
        const text = input.message?.text?.trim();
        if (text) return text;
        await answerCb(input);
      }
    }

    async function newAdvertiser(): Promise<string | null | "cancel" | "cancel-command"> {
      const name = await askText(t("analytics-ask-adv-name"), false);
      if (name === "cancel-command") return "cancel-command";
      if (name === "cancel" || name === null) return "cancel";
      const legalName = await askText(t("analytics-ask-adv-legal"), true);
      if (legalName === "cancel-command") return "cancel-command";
      if (legalName === "cancel") return "cancel";
      let inn: string | null = null;
      for (;;) {
        const answer = await askText(t("analytics-ask-adv-inn"), true);
        if (answer === "cancel-command") return "cancel-command";
        if (answer === "cancel") return "cancel";
        if (answer === null || isValidInn(answer)) {
          inn = answer;
          break;
        }
        await ctx.reply(t("analytics-inn-invalid"));
      }
      const contact = await askText(t("analytics-ask-adv-contact"), true);
      if (contact === "cancel-command") return "cancel-command";
      if (contact === "cancel") return "cancel";
      const created = await conversation.external(() =>
        deps.advertisers.create(tenant, { name, legalName, inn, contact }),
      );
      if (!created.ok) {
        await ctx.reply(t(created.error.messageKey, created.error.params as never));
        return null;
      }
      return created.value.id;
    }

    async function advertiserStep(): Promise<boolean> {
      const recent = await conversation.external(async () => {
        const result = await deps.advertisers.recent(tenant, 5);
        return result.ok
          ? result.value.map((row) => ({ id: row.id, number: row.number, name: row.name }))
          : [];
      });
      const rows: InlineKeyboardButton[][] = recent.map((advertiser) => [
        {
          text: advertiser.name.slice(0, 48),
          callback_data: convoCb(`av.${advertiser.number}`),
        },
      ]);
      rows.push([
        { text: t("analytics-btn-new"), callback_data: convoCb("an") },
        { text: t("analytics-btn-skip"), callback_data: convoCb("as") },
        cancelButton(t),
      ]);
      await ctx.reply(t("analytics-ad-ask-advertiser"), {
        reply_markup: { inline_keyboard: rows },
      });

      for (;;) {
        const input = await waitWizard();
        const data = input.callbackQuery?.data;
        if (input.message?.text === "/cancel") {
          await answerCb(input);
          return stop({ reply: false });
        }
        if (data === AD_CANCEL) {
          await answerCb(input);
          return stop({ cancelled: true, screen: "advertiser" });
        }
        let advertiserId: string | null | undefined;
        if (data === convoCb("as")) advertiserId = null;
        if (data === convoCb("an")) {
          await answerCb(input);
          const created = await newAdvertiser();
          if (created === "cancel-command") return stop({ reply: false });
          if (created === "cancel") return stop({ cancelled: true, screen: "advertiser-new" });
          if (created !== null) advertiserId = created;
        } else {
          const picked = /^ad\|0\|av\.(\d+)$/.exec(data ?? "");
          if (picked) {
            advertiserId = recent.find((row) => row.number === Number(picked[1]))?.id;
          }
        }
        if (advertiserId === undefined) {
          await answerCb(input);
          continue;
        }
        await answerCb(input);
        const saved = await conversation.external(() =>
          deps.deals.setAdvertiser(tenant, arg.postNo, advertiserId),
        );
        if (!saved.ok) {
          await input.reply(t(saved.error.messageKey, saved.error.params as never));
          return false;
        }
        return true;
      }
    }

    async function eridStep(): Promise<boolean> {
      const requireErid = await conversation.external(async () => {
        const view = await deps.deals.getDealView(tenant.tenantId, arg.postId);
        return view?.settings.requireErid === true;
      });
      await ctx.reply(t("analytics-ad-ask-erid"), {
        reply_markup: promptKeyboard(
          t,
          requireErid ? [] : [{ text: t("analytics-btn-skip"), callback_data: convoCb("sk") }],
        ),
      });
      for (;;) {
        const input = await waitWizard();
        const data = input.callbackQuery?.data;
        if (input.message?.text === "/cancel") {
          await answerCb(input);
          return stop({ reply: false });
        }
        if (data === AD_CANCEL) {
          await answerCb(input);
          return stop({ cancelled: true, screen: "erid" });
        }
        let erid: string | null | undefined;
        if (!requireErid && data === convoCb("sk")) erid = null;
        const text = input.message?.text?.trim();
        if (text) erid = text;
        if (erid === undefined) {
          await answerCb(input);
          continue;
        }
        await answerCb(input);
        const saved = await conversation.external(() =>
          deps.deals.setErid(tenant, arg.postNo, erid),
        );
        if (!saved.ok) {
          await input.reply(t(saved.error.messageKey, saved.error.params as never));
          if (saved.error.code === "ad_erid_invalid") continue;
          return false;
        }
        return true;
      }
    }

    async function summary(): Promise<void> {
      const view = await conversation.external(() =>
        deps.deals.getDealView(tenant.tenantId, arg.postId),
      );
      if (!view) return;
      const label =
        view.deal.adLabel.customText ??
        renderAdLabel(view.settings.adLabelTemplate, {
          legalName: view.advertiser?.legalName ?? null,
          advertiserName: view.advertiser?.name ?? null,
          inn: view.advertiser?.inn ?? null,
          erid: view.deal.erid ?? null,
        });
      await ctx.reply(
        t("analytics-ad-summary", {
          postNo: arg.postNo,
          price: formatMoney(view.deal.priceMinor, view.deal.currency, locale),
          advertiser: view.advertiser?.name ?? t("analytics-no-advertiser"),
          label,
        }),
        { reply_markup: dealKeyboard(t, arg.postNo) },
      );
    }

    const steps: readonly AdDealStep[] = arg.step ? [arg.step] : ["price", "advertiser", "erid"];
    for (const step of steps) {
      log.debug({ postId: arg.postId, step }, "ad deal step");
      const done =
        step === "price"
          ? await priceStep()
          : step === "advertiser"
            ? await advertiserStep()
            : await eridStep();
      if (!done) return;
    }
    await summary();
  };
}
