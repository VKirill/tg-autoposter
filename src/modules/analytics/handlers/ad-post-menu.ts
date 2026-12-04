import type { Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import { backRow, mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi, PostMenuContribution, Translate } from "../../posts/index.js";
import { renderAdLabel } from "../models/ad-label.js";
import { formatMoney } from "../models/money.js";
import type { AdDealService } from "../services/ad-deal-service.js";
import {
  AD_DEAL_CONVERSATION,
  dealKeyboard,
  type AdDealConversationArg,
  type AdDealStep,
} from "./ad-deal-conversation.js";
import { statsRefreshCallback } from "./stats-menu.js";

const AD_CALLBACK = /^ad\|(\d+)\|(.+)$/;
const VISIBLE_STATUSES = new Set(["draft", "scheduled", "published"]);

export interface AdPostMenuDeps {
  readonly deals: AdDealService;
  readonly channels: Pick<ChannelsApi, "requirePermission" | "hasAnyPermission">;
  readonly posts: Pick<PostsApi, "findPostByNumber">;
  /** Standard post-card renderer exposed by the posts module. */
  readonly renderPostCard?: (
    ctx: BotContext,
    tenant: TenantContext,
    postNo: number,
  ) => Promise<void>;
  /** Manual stats refresh on published cards while the MTProto keys are configured (Task 41). */
  readonly viewsEnabled?: boolean;
}

async function canViewStats(
  channels: AdPostMenuDeps["channels"],
  actor: TenantContext,
  channelId: string | null,
): Promise<boolean> {
  if (channelId) return (await channels.requirePermission(actor, channelId, "view_stats")).ok;
  return channels.hasAnyPermission(actor, "view_stats");
}

function moneyLocale(t: Translate): string {
  return t("analytics-paid-yes") === "paid" ? "en" : "ru";
}

async function canManageAds(
  channels: AdPostMenuDeps["channels"],
  actor: TenantContext,
  channelId: string | null,
): Promise<boolean> {
  if (channelId) return (await channels.requirePermission(actor, channelId, "manage_ads")).ok;
  return channels.hasAnyPermission(actor, "manage_ads");
}

function cb(postNo: number, arg: string): string {
  return encodeCallbackData("ad", postNo, arg);
}

/** Post-menu buttons and card lines contributed to draft/scheduled/published post cards. */
export function createAdPostMenuContribution(deps: AdPostMenuDeps): PostMenuContribution {
  return {
    id: "analytics",
    order: 300,
    async buttons(view, actor, t) {
      if (!VISIBLE_STATUSES.has(view.status)) return [];
      const rows: { text: string; callback_data: string }[][] = [];
      if (
        deps.viewsEnabled === true &&
        view.status === "published" &&
        (await canViewStats(deps.channels, actor, view.channelId))
      ) {
        rows.push([
          {
            text: t("analytics-btn-refresh-stats"),
            callback_data: statsRefreshCallback(view.number),
          },
        ]);
      }
      if (!(await canManageAds(deps.channels, actor, view.channelId))) return rows;
      if (view.kind === "regular") {
        return [...rows, [{ text: t("analytics-btn-ad"), callback_data: cb(view.number, "t") }]];
      }
      const dealView = await deps.deals.getDealView(view.tenantId, view.id);
      return [
        ...rows,
        [{ text: t("analytics-btn-ad-on"), callback_data: cb(view.number, "x") }],
        [
          {
            text: t(dealView?.deal.paid ? "analytics-btn-paid-yes" : "analytics-btn-paid-no"),
            callback_data: cb(view.number, "p"),
          },
        ],
        [{ text: t("analytics-btn-deal"), callback_data: cb(view.number, "d") }],
      ];
    },

    async cardLines(view, actor, t) {
      if (view.kind !== "ad" || !VISIBLE_STATUSES.has(view.status)) return [];
      if (!(await canManageAds(deps.channels, actor, view.channelId))) return [];
      const dealView = await deps.deals.getDealView(view.tenantId, view.id);
      if (!dealView) return [];
      const locale = moneyLocale(t);
      const paid = t(dealView.deal.paid ? "analytics-paid-yes" : "analytics-paid-no");
      const lines = [
        t("analytics-card-ad", {
          price: formatMoney(dealView.deal.priceMinor, dealView.deal.currency, locale),
          paid,
          advertiser: dealView.advertiser?.name ?? t("analytics-no-advertiser"),
        }),
      ];
      if (dealView.deal.erid) {
        lines.push(t("analytics-card-erid", { erid: dealView.deal.erid }));
      } else if (dealView.settings.requireErid) {
        lines.push(t("analytics-card-erid-missing"));
      }
      return lines;
    },
  };
}

async function alertError(ctx: BotContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t(error.messageKey, error.params as never),
    show_alert: true,
  });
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
      // Unmodified or too old: send a fresh card below.
    }
  }
  await ctx.reply(text, { reply_markup });
}

function conversationArg(
  ctx: BotContext,
  tenant: TenantContext,
  post: { id: string; number: number },
  step?: AdDealStep,
): AdDealConversationArg {
  return {
    locale: ctx.locale,
    tenantId: tenant.tenantId,
    botId: tenant.botId,
    actorTelegramId: tenant.actorTelegramId,
    role: tenant.role,
    postId: post.id,
    postNo: post.number,
    ...(step ? { step } : {}),
  };
}

/** Callback routing for `ad|<postNo>|…`. */
export function registerAdPostMenu(composer: Composer<BotContext>, deps: AdPostMenuDeps): void {
  async function renderDealCard(
    ctx: BotContext,
    tenant: TenantContext,
    postNo: number,
  ): Promise<void> {
    const post = await deps.posts.findPostByNumber(tenant.tenantId, postNo);
    const view = post ? await deps.deals.getDealView(tenant.tenantId, post.id) : null;
    if (!post || !view) {
      await showMenu(ctx, ctx.t("posts-error-not-found"), {
        inline_keyboard: [
          post ? backRow(ctx.t, encodeCallbackData("p", postNo, "card")) : mainMenuRow(ctx.t),
        ],
      });
      return;
    }
    const label =
      view.deal.adLabel.customText ??
      renderAdLabel(view.settings.adLabelTemplate, {
        legalName: view.advertiser?.legalName ?? null,
        advertiserName: view.advertiser?.name ?? null,
        inn: view.advertiser?.inn ?? null,
        erid: view.deal.erid ?? null,
      });
    await showMenu(
      ctx,
      ctx.t("analytics-ad-summary", {
        postNo,
        price: formatMoney(view.deal.priceMinor, view.deal.currency, ctx.locale),
        advertiser: view.advertiser?.name ?? ctx.t("analytics-no-advertiser"),
        label,
      }),
      dealKeyboard((key, params) => ctx.t(key, params), postNo),
    );
  }

  async function renderPost(ctx: BotContext, tenant: TenantContext, postNo: number): Promise<void> {
    if (deps.renderPostCard) {
      await deps.renderPostCard(ctx, tenant, postNo);
      return;
    }
    await renderDealCard(ctx, tenant, postNo);
  }

  async function enterDealConversation(
    ctx: BotContext,
    tenant: TenantContext,
    postNo: number,
    step?: AdDealStep,
  ): Promise<void> {
    const post = await deps.posts.findPostByNumber(tenant.tenantId, postNo);
    if (!post) {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await ctx.conversation.enter(
      AD_DEAL_CONVERSATION,
      conversationArg(ctx, tenant, { id: post.id, number: postNo }, step),
    );
  }

  composer.callbackQuery(AD_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const postNo = Number(ctx.match[1]);
    const action = ctx.match[2] ?? "";
    if (postNo === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    switch (action) {
      case "t": {
        const result = await deps.deals.enable(tenant, postNo);
        if (!result.ok) return alertError(ctx, result.error);
        await enterDealConversation(ctx, tenant, postNo);
        return;
      }
      case "x":
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t("analytics-ad-disable-confirm"), {
          inline_keyboard: [
            [
              { text: ctx.t("common-btn-yes"), callback_data: cb(postNo, "xy") },
              { text: ctx.t("common-btn-no"), callback_data: cb(postNo, "d") },
            ],
          ],
        });
        return;
      case "xy": {
        const result = await deps.deals.disable(tenant, postNo);
        if (!result.ok) return alertError(ctx, result.error);
        await ctx.answerCallbackQuery({ text: ctx.t("common-done") });
        await renderPost(ctx, tenant, postNo);
        return;
      }
      case "p": {
        const result = await deps.deals.togglePaid(tenant, postNo);
        if (!result.ok) return alertError(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderPost(ctx, tenant, postNo);
        return;
      }
      case "d":
        await ctx.answerCallbackQuery();
        await renderDealCard(ctx, tenant, postNo);
        return;
      case "ep":
        await enterDealConversation(ctx, tenant, postNo, "price");
        return;
      case "ea":
        await enterDealConversation(ctx, tenant, postNo, "advertiser");
        return;
      case "ee":
        await enterDealConversation(ctx, tenant, postNo, "erid");
        return;
      case "l": {
        const result = await deps.deals.toggleLabel(tenant, postNo);
        if (!result.ok) return alertError(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderDealCard(ctx, tenant, postNo);
        return;
      }
      default:
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
    }
  });
}
