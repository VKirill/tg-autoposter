import type { Conversation } from "@grammyjs/conversations";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import type { I18n, I18nParams } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  answerStaleCallback,
  backRow,
  CANCEL_CALLBACK,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import {
  encodeCallbackData,
  systemClock,
  type Clock,
  type TenantContext,
  type TenantRole,
} from "../../../shared/index.js";
import type { PostsApi } from "../../posts/index.js";
import type { BroadcastService } from "../services/broadcast-service.js";

export const BROADCAST_CONVERSATION = "audience-new-broadcast";

export interface BroadcastConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export interface BroadcastConversationDeps {
  readonly i18n: I18n;
  readonly broadcasts: BroadcastService;
  readonly posts: Pick<PostsApi, "buildContentFromMessage" | "parseDateTime">;
  readonly logger: Logger;
  readonly clock?: Clock;
}

interface ChannelChoice {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly timezone: string;
}

type ErrorOutcome =
  | { readonly ok: true; readonly id: string; readonly number: number }
  | { readonly ok: false; readonly errorKey: string; readonly params: I18nParams };

function actorOf(arg: BroadcastConversationArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

function cb(arg: string): string {
  return encodeCallbackData("bc", 0, arg);
}

function cancelButton(t: (key: string, params?: I18nParams) => string): InlineKeyboardButton {
  return { text: t("common-btn-cancel"), callback_data: cb("cx") };
}

function channelText(t: (key: string, params?: I18nParams) => string, count: number): string {
  return t("audience-broadcast-choose-channels", { count });
}

function channelKeyboard(
  t: (key: string, params?: I18nParams) => string,
  channels: readonly ChannelChoice[],
  selectedIds: readonly string[],
): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = channels.map((channel) => [
    {
      text: `${selectedIds.includes(channel.id) ? "☑" : "☐"} ${channel.title.slice(0, 48)}`,
      callback_data: cb(`c.${channel.number}`),
    },
  ]);
  rows.push([{ text: t("common-btn-confirm"), callback_data: cb("ok") }, cancelButton(t)]);
  return { inline_keyboard: rows };
}

function formatWhen(date: Date, locale: string, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: timezone })
    .setLocale(locale)
    .toFormat("ccc d LLL HH:mm");
}

function isWizardUpdate(ctx: BotConversationContext): boolean {
  const data = ctx.callbackQuery?.data;
  return (
    ctx.message !== undefined ||
    data === CANCEL_CALLBACK ||
    (typeof data === "string" && data.startsWith("bc|0|"))
  );
}

function isCancelData(data: string | undefined): boolean {
  return data === cb("cx") || data === CANCEL_CALLBACK;
}

async function showPrompt(
  ctx: BotConversationContext,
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

/** New broadcast wizard: content → channels → time → confirmation. */
export function createBroadcastConversation(deps: BroadcastConversationDeps) {
  const log = deps.logger.child({ conversation: BROADCAST_CONVERSATION });
  const clock = deps.clock ?? systemClock;
  return async function broadcastConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: BroadcastConversationArg,
  ): Promise<void> {
    const locale = deps.i18n.locales.find((l) => l === arg.locale) ?? deps.i18n.defaultLocale;
    const t = (key: string, params?: I18nParams) => deps.i18n.t(locale, key, params);
    const tenant = actorOf(arg);

    const backKeyboard = { inline_keyboard: [backRow(t, cb("l.0"))] };
    const contentKeyboard = { inline_keyboard: [[cancelButton(t)]] };

    async function waitWizard() {
      return conversation.waitUntil(isWizardUpdate, { otherwise: answerStaleCallback });
    }

    async function cancelWizard(
      draftId: string | null,
      options: { readonly screen: string; readonly reply?: boolean },
    ): Promise<void> {
      if (draftId) {
        await conversation.external(async () => {
          await deps.broadcasts.discardDraft(tenant, draftId);
        });
      }
      ctx.log.debug(
        { screen: options.screen, origin: "broadcast-list" },
        "audience dialog cancelled",
      );
      if (options.reply !== false) {
        await ctx.reply(t("common-cancelled"), { reply_markup: backKeyboard });
      }
    }

    await ctx.reply(t("audience-broadcast-send-content"), {
      reply_markup: contentKeyboard,
    });

    let draft: { readonly id: string; readonly number: number } | null = null;
    for (;;) {
      const input = await waitWizard();
      const data = input.callbackQuery?.data;
      if (isCancelData(data)) {
        if (data === cb("cx")) await input.answerCallbackQuery();
        await cancelWizard(null, {
          screen: "broadcast-content",
          reply: data === cb("cx"),
        });
        return;
      }
      const message = input.message;
      if (!message) {
        if (input.callbackQuery) await input.answerCallbackQuery();
        continue;
      }
      if (message.text === "/cancel") {
        await cancelWizard(null, { screen: "broadcast-content", reply: false });
        return;
      }
      if (message.media_group_id) {
        log.debug("broadcast input rejected: album");
        await input.reply(t("audience-broadcast-album-unsupported"), {
          reply_markup: contentKeyboard,
        });
        continue;
      }
      const built = await conversation.external(() =>
        deps.posts.buildContentFromMessage(
          message as unknown as Parameters<PostsApi["buildContentFromMessage"]>[0],
        ),
      );
      if (!built.ok) {
        await input.reply(t("audience-broadcast-send-content"), {
          reply_markup: contentKeyboard,
        });
        continue;
      }
      const content = built.value;
      const created: ErrorOutcome = await conversation.external(async () => {
        const result = await deps.broadcasts.createDraft(tenant, content);
        if (!result.ok) {
          return {
            ok: false,
            errorKey: result.error.messageKey,
            params: result.error.params as I18nParams,
          };
        }
        return { ok: true, id: result.value.id, number: result.value.number };
      });
      if (!created.ok) {
        await input.reply(t(created.errorKey, created.params), { reply_markup: backKeyboard });
        return;
      }
      draft = { id: created.id, number: created.number };
      break;
    }

    const channels = await conversation.external(async () => {
      const rows = await deps.broadcasts.listChannelsForBroadcast(tenant);
      return rows.map((channel) => ({
        id: channel.id,
        number: channel.number,
        title: channel.title,
        timezone: channel.timezone,
      }));
    });
    if (channels.length === 0) {
      await cancelWizard(draft.id, { screen: "broadcast-channels" });
      return;
    }

    const selectedIds: string[] = [];
    let audienceCount = 0;
    await ctx.reply(channelText(t, audienceCount), {
      reply_markup: channelKeyboard(t, channels, selectedIds),
    });

    for (;;) {
      const input = await waitWizard();
      const data = input.callbackQuery?.data;
      if (isCancelData(data)) {
        if (data === cb("cx")) await input.answerCallbackQuery();
        await cancelWizard(draft.id, {
          screen: "broadcast-channels",
          reply: data === cb("cx"),
        });
        return;
      }
      if (!data) {
        if (input.message?.text === "/cancel") {
          await cancelWizard(draft.id, { screen: "broadcast-channels", reply: false });
          return;
        }
        await input.reply(channelText(t, audienceCount), {
          reply_markup: channelKeyboard(t, channels, selectedIds),
        });
        continue;
      }
      const toggle = /^bc\|0\|c\.(\d+)$/.exec(data);
      if (toggle) {
        const channel = channels.find((row) => row.number === Number(toggle[1]));
        if (channel) {
          const index = selectedIds.indexOf(channel.id);
          if (index >= 0) selectedIds.splice(index, 1);
          else selectedIds.push(channel.id);
          audienceCount = await conversation.external(() =>
            deps.broadcasts.estimateAudience(tenant, selectedIds),
          );
        }
        await input.answerCallbackQuery();
        await showPrompt(
          input,
          channelText(t, audienceCount),
          channelKeyboard(t, channels, selectedIds),
        );
        continue;
      }
      if (data === cb("ok")) {
        if (audienceCount === 0 || selectedIds.length === 0) {
          await input.answerCallbackQuery({
            text: t("audience-broadcast-empty"),
            show_alert: true,
          });
          continue;
        }
        await input.answerCallbackQuery();
        break;
      }
      await input.answerCallbackQuery({ text: t("common-error-expired") });
    }

    const firstSelected = channels.find((channel) => channel.id === selectedIds[0]) ?? channels[0];
    const timezone = firstSelected?.timezone ?? "UTC";
    const timeKeyboard: InlineKeyboardMarkup = {
      inline_keyboard: [
        [{ text: t("audience-broadcast-now"), callback_data: cb("now") }, cancelButton(t)],
      ],
    };
    await ctx.reply(t("audience-broadcast-choose-time"), {
      reply_markup: timeKeyboard,
    });

    let sendAt: Date | "now" | null;
    for (;;) {
      const input = await waitWizard();
      const data = input.callbackQuery?.data;
      if (isCancelData(data)) {
        if (data === cb("cx")) await input.answerCallbackQuery();
        await cancelWizard(draft.id, {
          screen: "broadcast-time",
          reply: data === cb("cx"),
        });
        return;
      }
      if (data === cb("now")) {
        await input.answerCallbackQuery();
        sendAt = "now";
        break;
      }
      const text = input.message?.text?.trim();
      if (!text) {
        if (input.callbackQuery) await input.answerCallbackQuery();
        continue;
      }
      if (text === "/cancel") {
        await cancelWizard(draft.id, { screen: "broadcast-time", reply: false });
        return;
      }
      const now = await conversation.external(() => clock.nowMs());
      const parsed = deps.posts.parseDateTime(text, { now: new Date(now), timezone });
      if (!parsed.ok) {
        await input.reply(t(`posts-datetime-${parsed.error.code}`), {
          reply_markup: timeKeyboard,
        });
        continue;
      }
      sendAt = parsed.value;
      break;
    }

    const chosenAt = sendAt;
    const when =
      chosenAt === "now" ? t("audience-broadcast-now") : formatWhen(chosenAt, locale, timezone);
    const count = await conversation.external(() =>
      deps.broadcasts.estimateAudience(tenant, selectedIds),
    );
    await ctx.reply(t("audience-broadcast-confirm", { number: draft.number, count, when }), {
      reply_markup: {
        inline_keyboard: [
          [{ text: t("common-btn-confirm"), callback_data: cb("go") }, cancelButton(t)],
        ],
      },
    });

    for (;;) {
      const input = await waitWizard();
      const data = input.callbackQuery?.data;
      if (isCancelData(data)) {
        if (data === cb("cx")) await input.answerCallbackQuery();
        await cancelWizard(draft.id, {
          screen: "broadcast-confirm",
          reply: data === cb("cx"),
        });
        return;
      }
      if (data !== cb("go")) {
        if (input.message?.text === "/cancel") {
          await cancelWizard(draft.id, { screen: "broadcast-confirm", reply: false });
          return;
        }
        if (input.callbackQuery) await input.answerCallbackQuery();
        continue;
      }
      await input.answerCallbackQuery();
      const at = chosenAt;
      const scheduled = await conversation.external(async () => {
        const result = await deps.broadcasts.schedule(tenant, draft.id, selectedIds, at);
        if (!result.ok) {
          return {
            ok: false as const,
            errorKey: result.error.messageKey,
            params: result.error.params as I18nParams,
          };
        }
        return { ok: true as const };
      });
      if (!scheduled.ok) {
        await input.reply(t(scheduled.errorKey, scheduled.params), { reply_markup: backKeyboard });
        return;
      }
      await input.reply(t("audience-broadcast-scheduled", { number: draft.number, when }), {
        reply_markup: backKeyboard,
      });
      return;
    }
  };
}
