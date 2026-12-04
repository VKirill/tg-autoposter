import type { Conversation } from "@grammyjs/conversations";
import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext, type TenantRole } from "../../../shared/index.js";
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import { renderAdLabel, validateLabelTemplate } from "../models/ad-label.js";

export const LABEL_TEMPLATE_CONVERSATION = "analytics-label-template";

const MK_CALLBACK = /^mk\|(\d+)\|(.+)$/;
const MK_CANCEL = "mk|0|cx";

export interface LabelTemplateConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
  readonly channelNo: number;
  readonly channelId: string;
}

export interface MarkingSettingsDeps {
  readonly channels: Pick<
    ChannelsApi,
    | "listChannelsWithPermission"
    | "getChannelByNumber"
    | "getChannelSettings"
    | "updateChannelSettings"
  >;
  readonly i18n: I18n;
}

type T = (key: string, params?: I18nParams) => string;

function actorOf(arg: LabelTemplateConversationArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

function cb(shortId: number, arg: string): string {
  return encodeCallbackData("mk", shortId, arg);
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
      // Fall through to a fresh message for expired cards.
    }
  }
  await ctx.reply(text, { reply_markup });
}

function sampleLabel(template: string | undefined, t: T): string {
  return renderAdLabel(template, {
    legalName: t("analytics-marking-sample-legal-name"),
    advertiserName: t("analytics-marking-sample-advertiser-name"),
    inn: "7707083893",
    erid: "abc123",
  });
}

function isWizardUpdate(ctx: BotConversationContext): boolean {
  const data = ctx.callbackQuery?.data;
  return ctx.message !== undefined || (typeof data === "string" && data.startsWith("mk|0|"));
}

/** Asks, validates and stores one channel label template. */
export function createLabelTemplateConversation(deps: MarkingSettingsDeps) {
  return async function labelTemplateConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: LabelTemplateConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t: T = (key, params) => deps.i18n.t(locale, key, params);
    const tenant = actorOf(arg);
    await ctx.reply(t("analytics-marking-ask-template"), {
      reply_markup: {
        inline_keyboard: [cancelRow(t, MK_CANCEL)],
      },
    });
    for (;;) {
      const input = await conversation.waitUntil(isWizardUpdate, {
        otherwise: answerStaleCallback,
      });
      const data = input.callbackQuery?.data;
      if (input.callbackQuery) await input.answerCallbackQuery();
      if (input.message?.text === "/cancel") return;
      if (data === MK_CANCEL) {
        ctx.log.debug(
          { screen: "label-template", origin: `marking-channel:${arg.channelNo}` },
          "analytics dialog cancelled",
        );
        await ctx.reply(t("common-cancelled"), {
          reply_markup: { inline_keyboard: [backRow(t, cb(arg.channelNo, "c"))] },
        });
        return;
      }
      const template = input.message?.text?.trim();
      if (!template) continue;
      if (!validateLabelTemplate(template).ok) {
        await ctx.reply(t("analytics-marking-template-invalid"));
        continue;
      }
      const saved = await conversation.external(() =>
        deps.channels.updateChannelSettings(tenant, arg.channelId, {
          adLabelTemplate: template,
        }),
      );
      if (!saved.ok) {
        await ctx.reply(t(saved.error.messageKey, saved.error.params as never));
        return;
      }
      await ctx.reply(t("analytics-marking-preview", { label: sampleLabel(template, t) }));
      return;
    }
  };
}

/** Channel list and per-channel erid/template marking settings (`mk|…`). */
export function registerMarkingSettings(
  composer: Composer<BotContext>,
  deps: MarkingSettingsDeps,
): void {
  async function renderChannelList(ctx: BotContext, tenant: TenantContext): Promise<void> {
    const channels = await deps.channels.listChannelsWithPermission(tenant, "manage_channel");
    const rows: InlineKeyboardButton[][] = channels.map((channel) => [
      {
        text: channel.title.slice(0, 55),
        callback_data: cb(channel.number, "c"),
      },
    ]);
    rows.push([
      { text: ctx.t("common-btn-back"), callback_data: encodeCallbackData("av", 0, "pg.0") },
    ]);
    await showMenu(ctx, ctx.t("analytics-marking-list-title"), { inline_keyboard: rows });
  }

  async function renderChannel(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
  ): Promise<void> {
    const settings = await deps.channels.getChannelSettings(tenant.tenantId, channel.id);
    const text = [
      ctx.t("analytics-marking-title", { channel: channel.title }),
      settings.requireErid
        ? ctx.t("analytics-marking-require-on")
        : ctx.t("analytics-marking-require-off"),
      ctx.t("analytics-marking-preview", { label: sampleLabel(settings.adLabelTemplate, ctx.t) }),
    ].join("\n");
    await showMenu(ctx, text, {
      inline_keyboard: [
        [
          {
            text: ctx.t(
              settings.requireErid
                ? "analytics-marking-require-on"
                : "analytics-marking-require-off",
            ),
            callback_data: cb(channel.number, "r"),
          },
        ],
        [{ text: ctx.t("analytics-btn-template"), callback_data: cb(channel.number, "t") }],
        [{ text: ctx.t("analytics-btn-template-reset"), callback_data: cb(channel.number, "d") }],
        [{ text: ctx.t("common-btn-back"), callback_data: cb(0, "l") }],
      ],
    });
  }

  composer.callbackQuery(MK_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const action = ctx.match[2] ?? "";
    if (number === 0 && action === "l") {
      await ctx.answerCallbackQuery();
      ctx.log.debug({ screen: "marking-list", origin: "marking-channel" }, "analytics back");
      await renderChannelList(ctx, tenant);
      return;
    }
    if (number === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    const channel = await deps.channels.getChannelByNumber(tenant, number);
    if (!channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired"), show_alert: true });
      return;
    }
    if (action === "c") {
      await ctx.answerCallbackQuery();
      await renderChannel(ctx, tenant, channel);
      return;
    }
    if (action === "r") {
      const settings = await deps.channels.getChannelSettings(tenant.tenantId, channel.id);
      const result = await deps.channels.updateChannelSettings(tenant, channel.id, {
        requireErid: !settings.requireErid,
      });
      if (!result.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t(result.error.messageKey, result.error.params as never),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("common-done") });
      await renderChannel(ctx, tenant, channel);
      return;
    }
    if (action === "d") {
      const result = await deps.channels.updateChannelSettings(tenant, channel.id, {
        adLabelTemplate: null,
      });
      if (!result.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t(result.error.messageKey, result.error.params as never),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("common-done") });
      await renderChannel(ctx, tenant, channel);
      return;
    }
    if (action === "t") {
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(LABEL_TEMPLATE_CONVERSATION, {
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
        channelNo: number,
        channelId: channel.id,
      });
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
