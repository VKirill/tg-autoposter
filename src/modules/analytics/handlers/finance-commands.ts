import type { Conversation } from "@grammyjs/conversations";
import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import { DateTime } from "luxon";

import type { I18n, I18nParams, Locale } from "../../../infrastructure/i18n/index.js";
import {
  answerStaleCallback,
  backRow,
  mainMenuRow,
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
import type { ChannelsApi, ChannelView } from "../../channels/index.js";
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  parseFinanceEntry,
  type ParsedFinanceEntry,
} from "../models/finance-entry-parser.js";
import { formatMoney } from "../models/money.js";
import type { FinanceKind } from "../schema.js";
import type { FinanceService } from "../services/finance-service.js";

export const FINANCE_ENTRY_CONVERSATION = "analytics-finance-entry";
const FE_CALLBACK = /^fe\|([^|]+)\|(.+)$/;
const FE_CANCEL = "fe|0|cx";

interface EntryNavigation {
  readonly channelNo: number;
  readonly month: string;
}

function parseEntryAction(
  action: string,
): ({ readonly kind: "d" | "dy" } & Partial<EntryNavigation>) | null {
  const match = /^(dy?)(?:\.(\d+)\.(\d{6}))?$/.exec(action);
  if (!match) return null;
  return {
    kind: match[1] as "d" | "dy",
    ...(match[2] ? { channelNo: Number(match[2]) } : {}),
    ...(match[3] ? { month: match[3] } : {}),
  };
}

function entryMonth(date: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(date);
  return match ? `${match[1]}${match[2]}` : undefined;
}

export interface FinanceEntryConversationArg {
  readonly locale: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
  readonly kind: FinanceKind;
  readonly initialText: string;
}

export interface FinanceCommandsDeps {
  readonly finance: FinanceService;
  readonly channels: Pick<
    ChannelsApi,
    "listChannelsWithPermission" | "getChannel" | "requirePermission"
  >;
  readonly i18n: I18n;
  readonly clock?: Clock;
}

type T = (key: string, params?: I18nParams) => string;

function actorOf(arg: FinanceEntryConversationArg): TenantContext {
  return {
    tenantId: arg.tenantId,
    botId: arg.botId,
    actorTelegramId: arg.actorTelegramId,
    role: arg.role,
  };
}

function isWizardUpdate(ctx: BotConversationContext): boolean {
  const data = ctx.callbackQuery?.data;
  return ctx.message !== undefined || (typeof data === "string" && data.startsWith("fe|"));
}

function categoriesOf(kind: FinanceKind): readonly string[] {
  return kind === "expense" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
}

function categoryKeyboard(t: T, kind: FinanceKind): InlineKeyboardButton[][] {
  const buttons = categoriesOf(kind).map((category) => ({
    text: t(`analytics-category-${category}`),
    callback_data: encodeCallbackData("fe", 0, `cat.${category}`),
  }));
  const rows: InlineKeyboardButton[][] = [];
  for (let index = 0; index < buttons.length; index += 2)
    rows.push(buttons.slice(index, index + 2));
  rows.push([{ text: t("common-btn-cancel"), callback_data: FE_CANCEL }]);
  return rows;
}

function channelKeyboard(t: T, channels: readonly ChannelView[]): InlineKeyboardButton[][] {
  return [
    ...channels.map((channel) => [
      {
        text: channel.title.slice(0, 55),
        callback_data: encodeCallbackData("fe", channel.number, "ch"),
      },
    ]),
    [{ text: t("common-btn-cancel"), callback_data: FE_CANCEL }],
  ];
}

/** Amount → category → channel wizard for `/income` and `/expense`. */
export function createFinanceEntryConversation(deps: FinanceCommandsDeps) {
  const clock = deps.clock ?? systemClock;
  return async function financeEntryConversation(
    conversation: Conversation<BotContext, BotConversationContext>,
    ctx: BotConversationContext,
    arg: FinanceEntryConversationArg,
  ): Promise<void> {
    const locale = (deps.i18n.locales.find((l) => l === arg.locale) ??
      deps.i18n.defaultLocale) as Locale;
    const t: T = (key, params) => deps.i18n.t(locale, key, params);
    const tenant = actorOf(arg);
    const cancelKeyboard = { inline_keyboard: [mainMenuRow(t)] };

    async function cancelDialog(input: BotConversationContext, screen: string): Promise<void> {
      if (input.callbackQuery) await input.answerCallbackQuery();
      ctx.log.debug({ screen, origin: "finance-command" }, "analytics dialog cancelled");
      await ctx.reply(t("common-cancelled"), { reply_markup: cancelKeyboard });
    }

    async function readEntry(): Promise<ParsedFinanceEntry | null> {
      let text = arg.initialText.trim();
      if (text === "") {
        await ctx.reply(t("analytics-finance-ask"), {
          reply_markup: {
            inline_keyboard: [[{ text: t("common-btn-cancel"), callback_data: FE_CANCEL }]],
          },
        });
        const input = await conversation.waitUntil(isWizardUpdate, {
          otherwise: answerStaleCallback,
        });
        if (input.message?.text === "/cancel") return null;
        if (input.callbackQuery?.data === FE_CANCEL) {
          await cancelDialog(input, "finance-amount");
          return null;
        }
        if (input.callbackQuery) await input.answerCallbackQuery();
        text = input.message?.text?.trim() ?? "";
      }
      const parsed = parseFinanceEntry(text);
      if (!parsed) await ctx.reply(t("analytics-finance-invalid"));
      return parsed;
    }

    const parsed = await readEntry();
    if (!parsed) return;
    await ctx.reply(t("analytics-finance-choose-category"), {
      reply_markup: { inline_keyboard: categoryKeyboard(t, arg.kind) },
    });

    let category: string | null = null;
    let channel: ChannelView | null = null;
    const channels = await conversation.external(() =>
      deps.channels.listChannelsWithPermission(tenant, "manage_ads"),
    );
    for (;;) {
      const input = await conversation.waitUntil(isWizardUpdate, {
        otherwise: answerStaleCallback,
      });
      const data = input.callbackQuery?.data ?? "";
      if (input.message?.text === "/cancel") return;
      if (data === FE_CANCEL) {
        await cancelDialog(input, category ? "finance-channel" : "finance-category");
        return;
      }
      if (input.callbackQuery) await input.answerCallbackQuery();
      if (!category) {
        const match = /^fe\|0\|cat\.([a-z_]+)$/.exec(data);
        if (!match || !categoriesOf(arg.kind).includes(match[1] as string)) continue;
        category = match[1] as string;
        if (channels.length === 0) {
          await ctx.reply(t("analytics-no-channels"));
          return;
        }
        if (channels.length === 1) {
          channel = channels[0] ?? null;
          break;
        }
        await ctx.reply(t("analytics-choose-channel"), {
          reply_markup: { inline_keyboard: channelKeyboard(t, channels) },
        });
        continue;
      }
      const match = /^fe\|([^|]+)\|ch$/.exec(data);
      if (!match) continue;
      channel = channels.find((item) => String(item.number) === match[1]) ?? null;
      if (!channel) continue;
      break;
    }
    if (!category || !channel) return;

    const today = DateTime.fromJSDate(clock.now(), { zone: "utc" })
      .setZone(channel.timezone)
      .toISODate() as string;
    const saved = await conversation.external(() =>
      deps.finance.create(tenant, {
        channelId: channel.id,
        date: today,
        kind: arg.kind,
        amountMinor: parsed.amountMinor,
        category,
        comment: parsed.comment,
      }),
    );
    if (!saved.ok) {
      await ctx.reply(t(saved.error.messageKey, saved.error.params as never));
      return;
    }
    await ctx.reply(
      t("analytics-finance-saved", {
        kind: t(`analytics-kind-${arg.kind}`),
        number: saved.value.number,
        amount: formatMoney(saved.value.amountMinor, "RUB", locale),
        category: t(`analytics-category-${category}`),
        channel: channel.title,
      }),
    );
  };
}

async function showText(ctx: BotContext, text: string, buttons: InlineKeyboardButton[][] = []) {
  const reply_markup = { inline_keyboard: buttons };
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

/** `/income`, `/expense` and deletion callbacks of finance entries. */
export function registerFinanceCommands(
  composer: Composer<BotContext>,
  deps: FinanceCommandsDeps,
): void {
  const enter = async (ctx: BotContext, kind: FinanceKind) => {
    if (!ctx.tenant) return;
    const tenant = ctx.tenant;
    await ctx.conversation.enter(FINANCE_ENTRY_CONVERSATION, {
      locale: ctx.locale,
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      actorTelegramId: tenant.actorTelegramId,
      role: tenant.role,
      kind,
      initialText: typeof ctx.match === "string" ? ctx.match.trim() : "",
    } satisfies FinanceEntryConversationArg);
  };
  composer.chatType("private").command("expense", (ctx) => enter(ctx, "expense"));
  composer.chatType("private").command("income", (ctx) => enter(ctx, "income"));

  composer.callbackQuery(FE_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const [, id, action] = ctx.match as unknown as [string, string, string];
    if (id === "0" || action === "ch") {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    const number = Number(id);
    const parsedAction = parseEntryAction(action);
    if (!Number.isInteger(number) || !parsedAction) return next();
    const entry = await deps.finance.get(tenant.tenantId, number);
    if (entry) {
      const permitted = await deps.channels.requirePermission(
        tenant,
        entry.channelId,
        "manage_ads",
      );
      if (!permitted.ok) {
        await ctx.answerCallbackQuery({
          text: ctx.t(permitted.error.messageKey, permitted.error.params as never),
          show_alert: true,
        });
        return;
      }
    }
    const entryChannel = entry ? await deps.channels.getChannel(tenant, entry.channelId) : null;
    const channelNo = parsedAction.channelNo ?? entryChannel?.number;
    const month = parsedAction.month ?? (entry ? entryMonth(entry.date) : undefined);
    const navigation: EntryNavigation | null =
      channelNo !== undefined && month ? { channelNo, month } : null;
    const entriesBack = navigation
      ? backRow(ctx.t, encodeCallbackData("st", navigation.channelNo, `f.${navigation.month}`))
      : mainMenuRow(ctx.t);
    if (parsedAction.kind === "d") {
      await ctx.answerCallbackQuery();
      const yesAction = navigation ? `dy.${navigation.channelNo}.${navigation.month}` : "dy";
      await showText(ctx, ctx.t("analytics-entry-delete-confirm", { number }), [
        [
          {
            text: ctx.t("common-btn-yes"),
            callback_data: encodeCallbackData("fe", number, yesAction),
          },
          {
            text: ctx.t("common-btn-no"),
            callback_data: navigation
              ? encodeCallbackData("st", navigation.channelNo, `f.${navigation.month}`)
              : encodeCallbackData("st", 0, "h"),
          },
        ],
      ]);
      return;
    }
    const removed = await deps.finance.remove(tenant, number);
    if (!removed.ok) {
      await ctx.answerCallbackQuery({
        text: ctx.t(removed.error.messageKey, removed.error.params as never),
        show_alert: true,
      });
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("analytics-entry-deleted") });
    await showText(ctx, ctx.t("analytics-entry-deleted"), [entriesBack]);
  });
}
