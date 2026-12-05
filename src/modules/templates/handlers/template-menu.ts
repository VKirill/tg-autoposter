import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import {
  DELETE_PRESETS_MINUTES,
  DELETE_WINDOW_MINUTES,
  PIN_PRESETS_MINUTES,
  formatPresetDurationKey,
} from "../../posts/index.js";

import type { TemplateProfile } from "../models/template-values.js";
import type {
  PostDefaultsState,
  TemplateService,
  TemplateState,
} from "../services/template-service.js";
import type { WatermarkSettingsService } from "../services/watermark-settings-service.js";
import { renderWatermarkMenu } from "./watermark-menu.js";
import { BUTTONS_CONVERSATION } from "./conversations/buttons-input.js";
import { REACTIONS_CONVERSATION } from "./conversations/reactions-input.js";
import type { TemplateConversationArg } from "./conversations/shared.js";
import { SIGNATURE_CONVERSATION } from "./conversations/signature-input.js";

/** `tp|<channelNo>|<r|a>.<action>` and `td|<channelNo>|<r|a>.<action>`. */
export const TEMPLATE_CALLBACK = /^tp\|(\d+)\|([ra])\.(.+)$/;
export const DEFAULTS_CALLBACK = /^td\|(\d+)\|([ra])\.(.+)$/;

export const REACTION_PRESETS: readonly (readonly string[])[] = [
  ["👍", "👎"],
  ["❤️", "🔥", "😂", "😢"],
  ["👍", "👎", "🤔"],
  ["🔥", "💯", "👏"],
];

export interface TemplateMenuDeps {
  readonly templates: TemplateService;
  readonly watermarks: WatermarkSettingsService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber" | "requirePermission">;
  readonly logger: Logger;
}

const code = (profile: TemplateProfile) => (profile === "ad" ? "a" : "r");
const profileOf = (letter: string): TemplateProfile => (letter === "a" ? "ad" : "regular");
const tpCb = (channelNo: number, profile: TemplateProfile, action: string) =>
  encodeCallbackData("tp", channelNo, `${code(profile)}.${action}`);
const tdCb = (channelNo: number, profile: TemplateProfile, field: string, value: number) =>
  encodeCallbackData("td", channelNo, `${code(profile)}.${field}.${value}`);
const tdActionCb = (channelNo: number, profile: TemplateProfile, action: string) =>
  encodeCallbackData("td", channelNo, `${code(profile)}.${action}`);

/** Edits the menu message in place; a press without a message gets a new one. */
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

function presetDurationLabel(ctx: BotContext, minutes: number): string {
  const { key, value } = formatPresetDurationKey(minutes);
  return ctx.t(key, { value });
}

function chunkRows<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

function templateText(ctx: BotContext, channel: ChannelView, template: TemplateState): string {
  const lines = [
    ctx.t("templates-title", {
      channel: channel.title,
      profile: ctx.t(`templates-profile-${template.profile}`),
    }),
    "",
    template.signature
      ? `${ctx.t("templates-signature")}:\n${template.signature.text}`
      : ctx.t("templates-signature-none"),
    ctx.t("templates-buttons", { count: template.buttons.flat().length }),
    ctx.t(template.commentsButton ? "templates-comments-on" : "templates-comments-off"),
    template.reactions.length > 0
      ? ctx.t("templates-reactions", { list: template.reactions.join(" ") })
      : ctx.t("templates-reactions-off"),
  ];
  return lines.join("\n");
}

function templateKeyboard(
  ctx: BotContext,
  channel: ChannelView,
  template: TemplateState,
): InlineKeyboardMarkup {
  const n = channel.number;
  const p = template.profile;
  const other: TemplateProfile = p === "regular" ? "ad" : "regular";
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: ctx.t("templates-switch-profile", { profile: ctx.t(`templates-profile-${other}`) }),
        callback_data: tpCb(n, other, "v"),
      },
    ],
  ];
  const withClear = (label: string, edit: string, clear: string, has: boolean) => [
    { text: label, callback_data: tpCb(n, p, edit) },
    ...(has ? [{ text: ctx.t("templates-clear"), callback_data: tpCb(n, p, clear) }] : []),
  ];
  rows.push(withClear(ctx.t("templates-signature"), "sg", "sx", template.signature !== null));
  rows.push(
    withClear(
      ctx.t("templates-buttons", { count: template.buttons.flat().length }),
      "bt",
      "bx",
      template.buttons.length > 0,
    ),
  );
  rows.push([
    {
      text: ctx.t(template.commentsButton ? "templates-comments-on" : "templates-comments-off"),
      callback_data: tpCb(n, p, "cm"),
    },
  ]);
  rows.push([
    {
      text:
        template.reactions.length > 0
          ? ctx.t("templates-reactions", { list: template.reactions.join(" ") })
          : ctx.t("templates-reactions-off"),
      callback_data: tpCb(n, p, "rx"),
    },
  ]);
  rows.push([{ text: ctx.t("templates-watermark-button"), callback_data: tpCb(n, p, "wm") }]);
  rows.push([{ text: ctx.t("templates-defaults"), callback_data: tpCb(n, p, "df") }]);
  rows.push([{ text: ctx.t("templates-preview"), callback_data: tpCb(n, p, "pv") }]);
  rows.push([
    { text: ctx.t("templates-back"), callback_data: encodeCallbackData("ch", n, "card") },
  ]);
  return { inline_keyboard: rows };
}

function reactionsKeyboard(ctx: BotContext, channelNo: number, profile: TemplateProfile) {
  const rows: InlineKeyboardButton[][] = REACTION_PRESETS.map((preset, index) => [
    { text: preset.join(" "), callback_data: tpCb(channelNo, profile, `rp.${index}`) },
  ]);
  rows.push([
    { text: ctx.t("templates-reactions-custom"), callback_data: tpCb(channelNo, profile, "rc") },
  ]);
  rows.push([
    { text: ctx.t("templates-reactions-off"), callback_data: tpCb(channelNo, profile, "ro") },
  ]);
  rows.push([{ text: ctx.t("templates-back"), callback_data: tpCb(channelNo, profile, "v") }]);
  return { inline_keyboard: rows };
}

function pinValueButtonText(ctx: BotContext, options: PostDefaultsState["options"]): string {
  if (options.pin !== true) {
    return `📌 ${ctx.t("templates-pin-none")}`;
  }
  if (!options.unpinAfterMinutes) {
    return `📌 ${ctx.t("templates-pin-forever-value")}`;
  }
  return `📌 ${ctx.t("templates-pin-for-value", {
    duration: presetDurationLabel(ctx, options.unpinAfterMinutes),
  })}`;
}

function deleteValueButtonText(ctx: BotContext, options: PostDefaultsState["options"]): string {
  if (!options.deleteAfterMinutes) {
    return `⏳ ${ctx.t("templates-delete-none")}`;
  }
  const key =
    options.deleteAfterMinutes <= DELETE_WINDOW_MINUTES
      ? "templates-delete-after-value"
      : "templates-delete-after-reminder-value";
  return `⏳ ${ctx.t(key, {
    duration: presetDurationLabel(ctx, options.deleteAfterMinutes),
  })}`;
}

function defaultsView(
  ctx: BotContext,
  channel: ChannelView,
  profile: TemplateProfile,
  defaults: PostDefaultsState,
): { text: string; keyboard: InlineKeyboardMarkup } {
  const n = channel.number;
  const o = defaults.options;
  const toggle = (label: string, on: boolean, field: string) => ({
    text: `${on ? "✅" : "⬜"} ${ctx.t(label)}`,
    callback_data: tdCb(n, profile, field, on ? 0 : 1),
  });
  const rows: InlineKeyboardButton[][] = [
    [{ text: pinValueButtonText(ctx, o), callback_data: tdActionCb(n, profile, "pm") }],
    [{ text: deleteValueButtonText(ctx, o), callback_data: tdActionCb(n, profile, "dm") }],
    [
      toggle("templates-default-silent", o.silent === true, "sil"),
      toggle("templates-default-protect", o.protect === true, "prt"),
    ],
    [toggle("templates-default-template", defaults.templateEnabled, "tpl")],
    [{ text: ctx.t("templates-back"), callback_data: tpCb(n, profile, "v") }],
  ];
  const text = `${ctx.t("templates-defaults")} — ${ctx.t(`templates-profile-${profile}`)}`;
  return { text, keyboard: { inline_keyboard: rows } };
}

function pinScreenView(
  ctx: BotContext,
  channel: ChannelView,
  profile: TemplateProfile,
  defaults: PostDefaultsState,
): { text: string; keyboard: InlineKeyboardMarkup } {
  const n = channel.number;
  const pinned = defaults.options.pin === true;
  const unpinAfter = defaults.options.unpinAfterMinutes;
  const presetButtons: InlineKeyboardButton[] = PIN_PRESETS_MINUTES.map((minutes) => ({
    text: `${pinned && unpinAfter === minutes ? "✅ " : ""}${ctx.t("templates-pin-preset", {
      duration: presetDurationLabel(ctx, minutes),
    })}`,
    callback_data: tdActionCb(n, profile, `pn.${minutes}`),
  }));
  const rows: InlineKeyboardButton[][] = [
    [
      {
        text: `${pinned && !unpinAfter ? "✅ " : ""}${ctx.t("templates-pin-forever")}`,
        callback_data: tdActionCb(n, profile, "pf"),
      },
      {
        text: `${!pinned ? "✅ " : ""}${ctx.t("templates-pin-none")}`,
        callback_data: tdActionCb(n, profile, "p0"),
      },
    ],
    ...chunkRows(presetButtons, 4),
    [{ text: ctx.t("templates-back"), callback_data: tpCb(n, profile, "df") }],
  ];
  return { text: ctx.t("templates-pin-screen"), keyboard: { inline_keyboard: rows } };
}

function deleteScreenView(
  ctx: BotContext,
  channel: ChannelView,
  profile: TemplateProfile,
  defaults: PostDefaultsState,
): { text: string; keyboard: InlineKeyboardMarkup } {
  const n = channel.number;
  const deleteAfter = defaults.options.deleteAfterMinutes;
  const presetButtons: InlineKeyboardButton[] = DELETE_PRESETS_MINUTES.map((minutes) => ({
    text: `${deleteAfter === minutes ? "✅ " : ""}${presetDurationLabel(ctx, minutes)}`,
    callback_data: tdActionCb(n, profile, `dl.${minutes}`),
  }));
  const rows: InlineKeyboardButton[][] = [
    ...chunkRows(presetButtons, 4),
    [
      {
        text: `${!deleteAfter ? "✅ " : ""}${ctx.t("templates-delete-none")}`,
        callback_data: tdActionCb(n, profile, "dl.0"),
      },
    ],
    [{ text: ctx.t("templates-back"), callback_data: tpCb(n, profile, "df") }],
  ];
  return { text: ctx.t("templates-delete-screen"), keyboard: { inline_keyboard: rows } };
}

/** The template menu opened from the channel card. */
export function registerTemplateMenu(composer: Composer<BotContext>, deps: TemplateMenuDeps): void {
  const { templates, channels } = deps;
  const log = deps.logger.child({ component: "template-menu" });

  async function resolve(
    ctx: BotContext,
    channelNo: number,
  ): Promise<{ tenant: TenantContext; channel: ChannelView } | null> {
    const tenant = ctx.tenant;
    if (!tenant) return null;
    const channel = await channels.getChannelByNumber(tenant, channelNo);
    if (!channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found") });
      return null;
    }
    const allowed = await channels.requirePermission(tenant, channel.id, "manage_templates");
    if (!allowed.ok) {
      await ctx.answerCallbackQuery({ text: ctx.t("templates-forbidden"), show_alert: true });
      return null;
    }
    return { tenant, channel };
  }

  async function renderTemplate(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    profile: TemplateProfile,
  ) {
    const template = await templates.getTemplate(tenant, channel.id, profile);
    await showMenu(
      ctx,
      templateText(ctx, channel, template),
      templateKeyboard(ctx, channel, template),
    );
  }

  async function renderDefaults(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    profile: TemplateProfile,
  ) {
    const defaults = await templates.getDefaults(tenant, channel.id, profile);
    const view = defaultsView(ctx, channel, profile, defaults);
    await showMenu(ctx, view.text, view.keyboard);
  }

  function conversationArg(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    profile: TemplateProfile,
  ): TemplateConversationArg {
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

  /** Sends the sample text rendered with the template, then reopens the menu. */
  async function sendPreview(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    profile: TemplateProfile,
  ) {
    const text = ctx.t("templates-sample-text");
    const rendered = await templates.renderHooks.render({
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      channelId: channel.id,
      postId: "00000000-0000-0000-0000-000000000000",
      postNumber: 0,
      kind: profile,
      content: {
        version: 1,
        text,
        entities: [],
        media: [],
        linkPreview: null,
        buttons: [],
        showCaptionAboveMedia: false,
        meta: { sourceMessageIds: [], mediaGroupId: null },
      },
      options: {},
      purpose: "preview",
    });
    if (!rendered.ok) {
      await ctx.reply(ctx.t("templates-preview-failed"));
      return;
    }
    await ctx.reply(rendered.value.content.text, {
      entities: rendered.value.content.entities.map((entity) => ({ ...entity })) as never,
      reply_markup: { inline_keyboard: rendered.value.keyboard },
      link_preview_options: { is_disabled: true },
    });
    await renderTemplate(ctx, tenant, channel, profile);
  }

  composer.callbackQuery(TEMPLATE_CALLBACK, async (ctx) => {
    const [, no, letter, action] = ctx.match as RegExpMatchArray;
    const resolved = await resolve(ctx, Number(no));
    if (!resolved) return;
    const { tenant, channel } = resolved;
    const profile = profileOf(letter ?? "r");
    log.debug({ channelId: channel.id, profile, action }, "template menu action");
    const saved = async (result: { ok: boolean; error?: { messageKey: string } }) => {
      if (!result.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t(result.error?.messageKey ?? "common-error-generic"),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("templates-saved") });
      await renderTemplate(ctx, tenant, channel, profile);
    };

    switch (action) {
      case "v":
      case "p":
        await ctx.answerCallbackQuery();
        await renderTemplate(ctx, tenant, channel, profile);
        return;
      case "sg":
        await ctx.answerCallbackQuery();
        await ctx.conversation.enter(
          SIGNATURE_CONVERSATION,
          conversationArg(ctx, tenant, channel, profile),
        );
        return;
      case "bt":
        await ctx.answerCallbackQuery();
        await ctx.conversation.enter(
          BUTTONS_CONVERSATION,
          conversationArg(ctx, tenant, channel, profile),
        );
        return;
      case "rc":
        await ctx.answerCallbackQuery();
        await ctx.conversation.enter(
          REACTIONS_CONVERSATION,
          conversationArg(ctx, tenant, channel, profile),
        );
        return;
      case "sx":
        await saved(await templates.clearSignature(tenant, channel.id, profile));
        return;
      case "bx":
        await saved(await templates.clearButtons(tenant, channel.id, profile));
        return;
      case "cm":
        await saved(await templates.toggleComments(tenant, channel.id, profile));
        return;
      case "ro":
        await saved(await templates.clearReactions(tenant, channel.id, profile));
        return;
      case "rx":
        await ctx.answerCallbackQuery();
        await showMenu(
          ctx,
          ctx.t("templates-reactions-choose"),
          reactionsKeyboard(ctx, channel.number, profile),
        );
        return;
      case "wm":
        await ctx.answerCallbackQuery();
        await renderWatermarkMenu(ctx, deps, tenant, channel, profile);
        return;
      case "df":
        await ctx.answerCallbackQuery();
        await renderDefaults(ctx, tenant, channel, profile);
        return;
      case "pv":
        await ctx.answerCallbackQuery();
        await sendPreview(ctx, tenant, channel, profile);
        return;
    }
    const preset = /^rp\.(\d)$/.exec(action ?? "");
    const emojis = preset ? REACTION_PRESETS[Number(preset[1])] : undefined;
    if (emojis) {
      await saved(await templates.setReactions(tenant, channel.id, profile, emojis));
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });

  composer.callbackQuery(DEFAULTS_CALLBACK, async (ctx) => {
    const [, no, letter, rawAction] = ctx.match as RegExpMatchArray;
    const resolved = await resolve(ctx, Number(no));
    if (!resolved) return;
    const { tenant, channel } = resolved;
    const profile = profileOf(letter ?? "r");
    const action = rawAction ?? "";

    if (action === "pm" || action === "dm") {
      await ctx.answerCallbackQuery();
      const defaults = await templates.getDefaults(tenant, channel.id, profile);
      const view =
        action === "pm"
          ? pinScreenView(ctx, channel, profile, defaults)
          : deleteScreenView(ctx, channel, profile, defaults);
      await showMenu(ctx, view.text, view.keyboard);
      return;
    }

    type DefaultsPatch = Parameters<TemplateService["setDefaults"]>[3];
    let patch: DefaultsPatch | null = null;
    let lifecycle: { field: string; minutes: number | null } | null = null;

    if (action === "pf") {
      patch = { pin: true, unpinAfterMinutes: null };
      lifecycle = { field: "pin", minutes: null };
    } else if (action === "p0") {
      patch = { pin: false, unpinAfterMinutes: null };
      lifecycle = { field: "pin", minutes: 0 };
    } else {
      const pnMatch = /^pn\.(\d+)$/.exec(action);
      const dlMatch = /^dl\.(\d+)$/.exec(action);
      const unMatch = /^un\.(\d+)$/.exec(action);
      const toggleMatch = /^(pin|sil|prt|tpl)\.([01])$/.exec(action);
      if (pnMatch) {
        const minutes = Number(pnMatch[1]);
        if ((PIN_PRESETS_MINUTES as readonly number[]).includes(minutes)) {
          patch = { pin: true, unpinAfterMinutes: minutes };
          lifecycle = { field: "unpinAfterMinutes", minutes };
        }
      } else if (dlMatch) {
        const minutes = Number(dlMatch[1]);
        if (minutes === 0 || (DELETE_PRESETS_MINUTES as readonly number[]).includes(minutes)) {
          patch = { deleteAfterMinutes: minutes === 0 ? null : minutes };
          lifecycle = { field: "deleteAfterMinutes", minutes: minutes === 0 ? null : minutes };
        }
      } else if (unMatch) {
        const minutes = Number(unMatch[1]);
        if (minutes === 0 || (PIN_PRESETS_MINUTES as readonly number[]).includes(minutes)) {
          patch =
            minutes === 0 ? { unpinAfterMinutes: null } : { pin: true, unpinAfterMinutes: minutes };
          lifecycle = { field: "unpinAfterMinutes", minutes: minutes === 0 ? null : minutes };
        }
      } else if (toggleMatch) {
        const field = toggleMatch[1];
        const value = Number(toggleMatch[2]) === 1;
        patch =
          field === "pin"
            ? { pin: value }
            : field === "sil"
              ? { silent: value }
              : field === "prt"
                ? { protect: value }
                : { templateEnabled: value };
      }
    }

    if (!patch) {
      log.warn(
        {
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          channelNo: channel.number,
          profile,
          action,
        },
        "post default arg rejected",
      );
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    const result = await templates.setDefaults(tenant, channel.id, profile, patch);
    if (!result.ok) {
      await ctx.answerCallbackQuery({ text: ctx.t(result.error.messageKey), show_alert: true });
      return;
    }
    if (lifecycle) {
      log.info(
        {
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          channelNo: channel.number,
          profile,
          field: lifecycle.field,
          minutes: lifecycle.minutes,
        },
        "post default lifecycle chosen",
      );
    }
    await ctx.answerCallbackQuery({ text: ctx.t("templates-saved") });
    await renderDefaults(ctx, tenant, channel, profile);
  });

  // Buttons of a preview do nothing.
  composer.callbackQuery(/^pv\|\d+\|p$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: ctx.t("templates-preview-button") });
  });
}
