import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { I18nParams } from "../../../infrastructure/i18n/index.js";
import { mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import {
  APPROVE_DELAY_PRESETS,
  MAX_WELCOME_MESSAGES,
  WELCOME_DELAY_PRESETS,
} from "../models/join-flow.js";
import type { JoinSettingsScreen, JoinSettingsService } from "../services/join-settings-service.js";
import {
  formatAudienceDelay,
  WELCOME_CONVERSATION,
  type WelcomeConversationArg,
} from "./welcome-conversation.js";

const AUDIENCE_CALLBACK = /^au\|(\d+)\|(.*)$/;

function cb(channelNumber: number, arg: string): string {
  return encodeCallbackData("au", channelNumber, arg);
}

export interface JoinSettingsMenuDeps {
  readonly joinSettings: JoinSettingsService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber">;
}

async function alert(ctx: BotContext, error: DomainError): Promise<void> {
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
      // Message content unchanged or too old: fall through to a fresh message.
    }
  }
  await ctx.reply(text, { reply_markup });
}

function delayLabel(ctx: BotContext, seconds: number, current: number): string {
  const label = formatAudienceDelay((key, params) => ctx.t(key, params as never), seconds);
  return seconds === current ? `• ${label}` : label;
}

function approveDelayRows(ctx: BotContext, n: number, current: number): InlineKeyboardButton[][] {
  const buttons = APPROVE_DELAY_PRESETS.map((seconds) => ({
    text: delayLabel(ctx, seconds, current),
    callback_data: cb(n, `ad.${seconds}`),
  }));
  return [buttons.slice(0, 3), buttons.slice(3)];
}

function mainKeyboard(
  ctx: BotContext,
  n: number,
  screen: JoinSettingsScreen,
): InlineKeyboardMarkup {
  const { settings, welcomes } = screen;
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: ctx.t(
          settings.autoApprove ? "audience-auto-approve-on" : "audience-auto-approve-off",
        ),
        callback_data: cb(n, "aa"),
      },
    ],
    ...approveDelayRows(ctx, n, settings.approveDelaySeconds),
    [
      {
        text: ctx.t(settings.welcomeEnabled ? "audience-welcome-on" : "audience-welcome-off"),
        callback_data: cb(n, "we"),
      },
    ],
    [
      {
        text: ctx.t(
          settings.startButtonEnabled ? "audience-start-button-on" : "audience-start-button-off",
        ),
        callback_data: cb(n, "sb"),
      },
    ],
    [
      {
        text: `${ctx.t("audience-welcome-add")} (${welcomes.length}/${MAX_WELCOME_MESSAGES})`,
        callback_data: cb(n, "wl"),
      },
    ],
    [{ text: ctx.t("common-btn-back"), callback_data: encodeCallbackData("ch", n, "card") }],
  ];
  return { inline_keyboard: rows };
}

function screenText(ctx: BotContext, screen: JoinSettingsScreen): string {
  const { stats, channel, settings } = screen;
  return [
    ctx.t("audience-screen", {
      title: channel.title,
      requested: stats.requested,
      members: stats.member,
      reachable: stats.reachable,
      blocked: stats.blocked,
    }),
    "",
    ctx.t("audience-approve-delay", {
      delay: formatAudienceDelay(
        (key, params) => ctx.t(key, params as never),
        settings.approveDelaySeconds,
      ),
    }),
  ].join("\n");
}

/** The join-requests and welcomes settings screens behind the channel card button. */
export function registerJoinSettingsMenu(
  composer: Composer<BotContext>,
  deps: JoinSettingsMenuDeps,
): void {
  const { joinSettings } = deps;

  async function loadScreen(
    ctx: BotContext,
    tenant: TenantContext,
    channelNumber: number,
  ): Promise<{ channelId: string; screen: JoinSettingsScreen } | null> {
    const channel = await deps.channels.getChannelByNumber(tenant, channelNumber);
    if (!channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found") });
      return null;
    }
    const screen = await joinSettings.getScreen(tenant, channel.id);
    if (!screen.ok) {
      await alert(ctx, screen.error);
      return null;
    }
    return { channelId: channel.id, screen: screen.value };
  }

  async function renderMain(ctx: BotContext, n: number, screen: JoinSettingsScreen): Promise<void> {
    await showMenu(ctx, screenText(ctx, screen), mainKeyboard(ctx, n, screen));
  }

  async function renderWelcomeList(
    ctx: BotContext,
    n: number,
    screen: JoinSettingsScreen,
  ): Promise<void> {
    const t = (key: string, params?: I18nParams) => ctx.t(key, params as never);
    const lines = [
      ctx.t("audience-welcome-list", { count: screen.welcomes.length }),
      ...screen.welcomes.map((welcome) =>
        ctx.t("audience-welcome-item", {
          position: welcome.position,
          delay: formatAudienceDelay(t, welcome.delaySeconds),
        }),
      ),
    ];
    const rows: InlineKeyboardButton[][] = screen.welcomes.map((welcome) => [
      {
        text: ctx.t("audience-welcome-item", {
          position: welcome.position,
          delay: formatAudienceDelay(t, welcome.delaySeconds),
        }),
        callback_data: cb(n, `wv.${welcome.position}`),
      },
    ]);
    if (screen.welcomes.length < MAX_WELCOME_MESSAGES) {
      rows.push([{ text: ctx.t("audience-welcome-add"), callback_data: cb(n, "wa") }]);
    }
    rows.push([{ text: ctx.t("common-btn-back"), callback_data: cb(n, "o") }]);
    await showMenu(ctx, lines.join("\n"), { inline_keyboard: rows });
  }

  async function renderWelcomeView(
    ctx: BotContext,
    n: number,
    screen: JoinSettingsScreen,
    position: number,
  ): Promise<void> {
    const welcome = screen.welcomes.find((row) => row.position === position);
    if (!welcome) {
      await showMenu(ctx, ctx.t("common-error-not-found"), {
        inline_keyboard: [[{ text: ctx.t("common-btn-back"), callback_data: cb(n, "wl") }]],
      });
      return;
    }
    const t = (key: string, params?: I18nParams) => ctx.t(key, params as never);
    const text = ctx.t("audience-welcome-item", {
      position: welcome.position,
      delay: formatAudienceDelay(t, welcome.delaySeconds),
    });
    const delayButtons = WELCOME_DELAY_PRESETS.map((seconds) => ({
      text: delayLabel(ctx, seconds, welcome.delaySeconds),
      callback_data: cb(n, `wt.${position}.${seconds}`),
    }));
    await showMenu(ctx, `${text}\n\n${ctx.t("audience-welcome-delay-prompt")}`, {
      inline_keyboard: [
        delayButtons.slice(0, 3),
        delayButtons.slice(3),
        [
          { text: ctx.t("audience-welcome-preview"), callback_data: cb(n, `wv.${position}`) },
          { text: ctx.t("audience-welcome-delete"), callback_data: cb(n, `wd.${position}`) },
        ],
        [{ text: ctx.t("common-btn-back"), callback_data: cb(n, "wl") }],
      ],
    });
  }

  composer.callbackQuery(AUDIENCE_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const n = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";

    if (arg === "cx") {
      await ctx.answerCallbackQuery();
      await ctx.conversation.exit(WELCOME_CONVERSATION).catch(() => undefined);
      ctx.log.debug(
        { screen: "welcome-cancel-fallback", origin: "welcome-list" },
        "audience dialog cancelled",
      );
      await ctx.reply(ctx.t("common-cancelled"), {
        reply_markup: { inline_keyboard: [mainMenuRow(ctx.t)] },
      });
      return;
    }
    if (n === 0) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    const loaded = await loadScreen(ctx, tenant, n);
    if (!loaded) return;
    const { channelId, screen } = loaded;

    switch (arg) {
      case "o":
        await ctx.answerCallbackQuery();
        await renderMain(ctx, n, screen);
        return;
      case "aa": {
        const result = await joinSettings.toggleAutoApprove(tenant, channelId);
        if (!result.ok) return alert(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderMain(ctx, n, result.value);
        return;
      }
      case "we": {
        const result = await joinSettings.toggleWelcome(tenant, channelId);
        if (!result.ok) return alert(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderMain(ctx, n, result.value);
        return;
      }
      case "sb": {
        const result = await joinSettings.toggleStartButton(tenant, channelId);
        if (!result.ok) return alert(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderMain(ctx, n, result.value);
        return;
      }
      case "wl":
        await ctx.answerCallbackQuery();
        await renderWelcomeList(ctx, n, screen);
        return;
      case "wa": {
        if (screen.welcomes.length >= MAX_WELCOME_MESSAGES) {
          await ctx.answerCallbackQuery({
            text: ctx.t("audience-welcome-limit", { max: MAX_WELCOME_MESSAGES }),
            show_alert: true,
          });
          return;
        }
        await ctx.answerCallbackQuery();
        const conversationArg: WelcomeConversationArg = {
          channelId,
          channelNo: n,
          locale: ctx.locale,
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          actorTelegramId: tenant.actorTelegramId,
          role: tenant.role,
        };
        await ctx.conversation.enter(WELCOME_CONVERSATION, conversationArg);
        return;
      }
    }

    const approveDelay = /^ad\.(\d+)$/.exec(arg);
    if (approveDelay) {
      const result = await joinSettings.setApproveDelay(tenant, channelId, Number(approveDelay[1]));
      if (!result.ok) return alert(ctx, result.error);
      await ctx.answerCallbackQuery();
      await renderMain(ctx, n, result.value);
      return;
    }

    const view = /^wv\.(\d+)$/.exec(arg);
    if (view) {
      const position = Number(view[1]);
      try {
        const preview = await joinSettings.previewWelcome(tenant, channelId, position);
        if (!preview.ok) return alert(ctx, preview.error);
      } catch (error) {
        ctx.log.warn({ err: error, channelId, position }, "welcome preview failed");
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-generic"), show_alert: true });
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("common-done") });
      await renderWelcomeView(ctx, n, screen, position);
      return;
    }

    const delay = /^wt\.(\d+)\.(\d+)$/.exec(arg);
    if (delay && Number(delay[1]) >= 1) {
      const position = Number(delay[1]);
      const result = await joinSettings.setWelcomeDelay(
        tenant,
        channelId,
        position,
        Number(delay[2]),
      );
      if (!result.ok) return alert(ctx, result.error);
      await ctx.answerCallbackQuery();
      const fresh = await joinSettings.getScreen(tenant, channelId);
      if (fresh.ok) await renderWelcomeView(ctx, n, fresh.value, position);
      return;
    }

    const remove = /^wd\.(\d+)$/.exec(arg);
    if (remove) {
      const position = Number(remove[1]);
      await ctx.answerCallbackQuery();
      await showMenu(ctx, ctx.t("audience-welcome-delete-confirm", { position }), {
        inline_keyboard: [
          [
            { text: ctx.t("common-btn-confirm"), callback_data: cb(n, `wD.${position}`) },
            { text: ctx.t("common-btn-cancel"), callback_data: cb(n, `wv.${position}`) },
          ],
        ],
      });
      return;
    }

    const confirmed = /^wD\.(\d+)$/.exec(arg);
    if (confirmed) {
      const result = await joinSettings.removeWelcome(tenant, channelId, Number(confirmed[1]));
      if (!result.ok) return alert(ctx, result.error);
      await ctx.answerCallbackQuery();
      const fresh = await joinSettings.getScreen(tenant, channelId);
      if (fresh.ok) await renderWelcomeList(ctx, n, fresh.value);
      return;
    }

    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
