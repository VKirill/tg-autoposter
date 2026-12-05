import type { Conversation } from "@grammyjs/conversations";
import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import type { TemplateProfile } from "../models/template-values.js";
import { WATERMARK_POSITIONS, type WatermarkSettings } from "../models/watermark-settings.js";
import type { WatermarkSettingsService } from "../services/watermark-settings-service.js";
import {
  cancelKeyboard,
  finishDialogCancel,
  isDialogInput,
  MAX_ATTEMPTS,
  templateCancelData,
  type TemplateConversationArg,
} from "./conversations/shared.js";

export const WATERMARK_CALLBACK = /^wm\|(\d+)\|([ra])\.(pos|op|sc|off|txt|img)\.(\d+)$/;
export const WATERMARK_TEXT_CONVERSATION = "templates-watermark-text";
export const WATERMARK_IMAGE_CONVERSATION = "templates-watermark-image";

const PNG_MAX_BYTES = 5 * 1024 * 1024;
const POSITION_SYMBOLS = ["↖", "↑", "↗", "←", "•", "→", "↙", "↓", "↘"] as const;
const OPACITY_PRESETS = [30, 50, 70, 100] as const;
const SCALE_PRESETS = [10, 20, 30, 40] as const;

export interface WatermarkMenuDeps {
  readonly watermarks: WatermarkSettingsService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber" | "requirePermission">;
  readonly i18n: I18n;
  readonly logger: Logger;
}

const letterOf = (profile: TemplateProfile) => (profile === "ad" ? "a" : "r");
const profileOf = (letter: string): TemplateProfile => (letter === "a" ? "ad" : "regular");
const wmCb = (channelNo: number, profile: TemplateProfile, action: string, arg: number | string) =>
  encodeCallbackData("wm", channelNo, `${letterOf(profile)}.${action}.${arg}`);
const templateMenuCb = (channelNo: number, profile: TemplateProfile) =>
  encodeCallbackData("tp", channelNo, `${letterOf(profile)}.v`);
const menuCb = (channelNo: number, profile: TemplateProfile) =>
  encodeCallbackData("tp", channelNo, `${letterOf(profile)}.wm`);

async function showMenu(ctx: BotContext, text: string, reply_markup: InlineKeyboardMarkup) {
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, { reply_markup });
      return;
    } catch (error) {
      if (error instanceof GrammyError && /message is not modified/i.test(error.description)) {
        return;
      }
      throw error;
    }
  }
  await ctx.reply(text, { reply_markup });
}

function defaultsText(
  settings: WatermarkSettings | null,
): Pick<WatermarkSettings, "position" | "opacityPercent" | "scalePercent"> {
  return {
    position: settings?.position ?? "bottom-right",
    opacityPercent: settings?.opacityPercent ?? 60,
    scalePercent: settings?.scalePercent ?? 25,
  };
}

function keyboard(
  ctx: BotContext,
  channelNo: number,
  profile: TemplateProfile,
  settings: WatermarkSettings | null,
): InlineKeyboardMarkup {
  const current = defaultsText(settings);
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: ctx.t("templates-watermark-btn-text"),
        callback_data: wmCb(channelNo, profile, "txt", 0),
      },
      {
        text: ctx.t("templates-watermark-btn-image"),
        callback_data: wmCb(channelNo, profile, "img", 0),
      },
    ],
  ];
  for (let row = 0; row < 3; row += 1) {
    rows.push(
      Array.from({ length: 3 }, (_, column) => {
        const index = row * 3 + column;
        const position = WATERMARK_POSITIONS[index] ?? "center";
        const active = settings?.position === position ? "• " : "";
        return {
          text: `${active}${POSITION_SYMBOLS[index] ?? "•"}`,
          callback_data: wmCb(channelNo, profile, "pos", index),
        };
      }),
    );
  }
  rows.push(
    OPACITY_PRESETS.map((opacity) => ({
      text: `${current.opacityPercent === opacity && settings ? "• " : ""}${opacity}%`,
      callback_data: wmCb(channelNo, profile, "op", opacity),
    })),
  );
  rows.push(
    SCALE_PRESETS.map((scale) => ({
      text: `${current.scalePercent === scale && settings ? "• " : ""}${scale}%`,
      callback_data: wmCb(channelNo, profile, "sc", scale),
    })),
  );
  rows.push([
    {
      text: ctx.t("templates-watermark-btn-off"),
      callback_data: wmCb(channelNo, profile, "off", 0),
    },
  ]);
  rows.push(backRow(ctx.t, templateMenuCb(channelNo, profile), "templates-back"));
  return { inline_keyboard: rows };
}

/** The watermark screen; the template menu opens it through `tp|<n>|<p>.wm`. */
export async function renderWatermarkMenu(
  ctx: BotContext,
  deps: Pick<WatermarkMenuDeps, "watermarks">,
  tenant: TenantContext,
  channel: ChannelView,
  profile: TemplateProfile,
): Promise<void> {
  const settings = await deps.watermarks.getWatermark(tenant.tenantId, channel.id, profile);
  const current = settings
    ? ctx.t("templates-watermark-current", {
        kind: ctx.t(`templates-watermark-kind-${settings.kind}`),
        position: ctx.t(`templates-watermark-position-${settings.position}`),
        opacity: settings.opacityPercent,
        scale: settings.scalePercent,
      })
    : ctx.t("templates-watermark-none");
  const text = [
    ctx.t("templates-watermark-title", { profile: ctx.t(`templates-profile-${profile}`) }),
    current,
  ].join("\n");
  await showMenu(ctx, text, keyboard(ctx, channel.number, profile, settings));
}

function backKeyboard(t: (key: string) => string, arg: TemplateConversationArg) {
  return {
    inline_keyboard: [backRow(t, menuCb(arg.channelNo, arg.profile), "templates-back")],
  };
}

function conversationTenant(arg: TemplateConversationArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

/** One text message becomes a text watermark with the documented defaults. */
export function createWatermarkTextConversation(deps: WatermarkMenuDeps) {
  return async function watermarkTextConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: TemplateConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((item) => item === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const back = backKeyboard((key) => t(key), arg);
    const cancelData = templateCancelData(arg, "wtx");
    await ctx.reply(t("templates-watermark-ask-text"), {
      reply_markup: cancelKeyboard(t, cancelData),
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(answer, t, back, "watermark-text-input", "watermark-menu");
        return;
      }
      const text = answer.message?.text?.trim();
      if (answer.message?.text === "/cancel") {
        return;
      }
      if (!text || text.length > 64) {
        await answer.reply(
          t("templates-watermark-invalid", { reason: t("templates-watermark-reason-text") }),
        );
        continue;
      }
      const settings: WatermarkSettings = {
        kind: "text",
        text,
        position: "bottom-right",
        opacityPercent: 60,
        scalePercent: 25,
      };
      const errorKey = await conversation.external(async () => {
        const result = await deps.watermarks.setWatermark(
          conversationTenant(arg),
          arg.channelId,
          arg.profile,
          settings,
        );
        return result.ok ? null : result.error.messageKey;
      });
      await answer.reply(t(errorKey ?? "templates-watermark-saved"), { reply_markup: back });
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: back });
  };
}

/** A PNG document becomes an image watermark; photos are refused to keep alpha. */
export function createWatermarkImageConversation(deps: WatermarkMenuDeps) {
  return async function watermarkImageConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: TemplateConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((item) => item === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const back = backKeyboard((key) => t(key), arg);
    const cancelData = templateCancelData(arg, "wix");
    await ctx.reply(t("templates-watermark-ask-image"), {
      reply_markup: cancelKeyboard(t, cancelData),
    });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const answer = await conversation.waitUntil((input) => isDialogInput(input, cancelData), {
        otherwise: answerStaleCallback,
      });
      if (answer.callbackQuery?.data === cancelData) {
        await finishDialogCancel(answer, t, back, "watermark-image-input", "watermark-menu");
        return;
      }
      const message = answer.message;
      if (!message) continue;
      if (message.text === "/cancel") {
        return;
      }
      if (message.photo) {
        await answer.reply(t("templates-watermark-image-as-document"));
        continue;
      }
      const document = message.document;
      const tooBig = (document?.file_size ?? 0) > PNG_MAX_BYTES;
      if (!document || document.mime_type !== "image/png" || tooBig) {
        const reason = tooBig
          ? t("templates-watermark-reason-too-big")
          : t("templates-watermark-reason-not-png");
        await answer.reply(t("templates-watermark-invalid", { reason }));
        continue;
      }
      const settings: WatermarkSettings = {
        kind: "image",
        imageFileId: document.file_id,
        imageFileUniqueId: document.file_unique_id,
        imageBotId: ctx.botRecord.id,
        position: "bottom-right",
        opacityPercent: 60,
        scalePercent: 25,
      };
      const errorKey = await conversation.external(async () => {
        const result = await deps.watermarks.setWatermark(
          conversationTenant(arg),
          arg.channelId,
          arg.profile,
          settings,
        );
        return result.ok ? null : result.error.messageKey;
      });
      await answer.reply(t(errorKey ?? "templates-watermark-saved"), { reply_markup: back });
      return;
    }
    await ctx.reply(t("common-cancelled"), { reply_markup: back });
  };
}

/** Handles the compact `wm|<channelNo>|<profile>.<action>.<arg>` callbacks. */
export function registerWatermarkMenu(
  composer: Composer<BotContext>,
  deps: WatermarkMenuDeps,
): void {
  const log = deps.logger.child({ component: "watermark-menu" });

  async function resolve(
    ctx: BotContext,
    channelNo: number,
  ): Promise<{ tenant: TenantContext; channel: ChannelView } | null> {
    const tenant = ctx.tenant;
    if (!tenant) return null;
    const channel = await deps.channels.getChannelByNumber(tenant, channelNo);
    if (!channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found") });
      return null;
    }
    const allowed = await deps.channels.requirePermission(tenant, channel.id, "manage_templates");
    if (!allowed.ok) {
      await ctx.answerCallbackQuery({ text: ctx.t("templates-forbidden"), show_alert: true });
      return null;
    }
    return { tenant, channel };
  }

  async function conversationArg(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    profile: TemplateProfile,
  ): Promise<TemplateConversationArg> {
    return {
      channelId: channel.id,
      channelNo: channel.number,
      profile,
      locale: ctx.locale,
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      actorTelegramId: tenant.actorTelegramId,
      role: tenant.role,
    };
  }

  composer.callbackQuery(WATERMARK_CALLBACK, async (ctx) => {
    const [, no, letter, action, rawArg] = ctx.match as RegExpMatchArray;
    const resolved = await resolve(ctx, Number(no));
    if (!resolved) return;
    const { tenant, channel } = resolved;
    const profile = profileOf(letter ?? "r");
    const arg = Number(rawArg);
    log.debug({ channelId: channel.id, profile, action }, "watermark menu action");

    if (action === "txt" || action === "img") {
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(
        action === "txt" ? WATERMARK_TEXT_CONVERSATION : WATERMARK_IMAGE_CONVERSATION,
        await conversationArg(ctx, tenant, channel, profile),
      );
      return;
    }

    if (action === "off") {
      const result = await deps.watermarks.setWatermark(tenant, channel.id, profile, null);
      if (!result.ok) {
        await ctx.answerCallbackQuery({ text: ctx.t(result.error.messageKey), show_alert: true });
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("templates-watermark-saved") });
      await renderWatermarkMenu(ctx, deps, tenant, channel, profile);
      return;
    }

    const current = await deps.watermarks.getWatermark(tenant.tenantId, channel.id, profile);
    if (!current) {
      await ctx.answerCallbackQuery({ text: ctx.t("templates-watermark-none"), show_alert: true });
      return;
    }
    const next: WatermarkSettings =
      action === "pos"
        ? { ...current, position: WATERMARK_POSITIONS[arg] ?? current.position }
        : action === "op"
          ? { ...current, opacityPercent: arg }
          : { ...current, scalePercent: arg };
    const result = await deps.watermarks.setWatermark(tenant, channel.id, profile, next);
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: ctx.t(result.error.messageKey, result.error.params as never),
        show_alert: true,
      });
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("templates-watermark-saved") });
    await renderWatermarkMenu(ctx, deps, tenant, channel, profile);
  });
}
