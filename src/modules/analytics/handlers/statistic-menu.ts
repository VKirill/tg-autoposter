import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import { backRow, mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, ChannelView, TenantDirectory } from "../../channels/index.js";
import type { FinanceService } from "../services/finance-service.js";
import type { MonthKey, ReportService } from "../services/report-service.js";
import { formatMoney } from "../models/money.js";

const ST_CALLBACK = /^st\|([^|]+)\|(.+)$/;
const MAX_ENTRIES = 20;

export interface StatisticMenuDeps {
  readonly reports: ReportService;
  readonly finance: FinanceService;
  readonly channels: Pick<ChannelsApi, "listChannelsWithPermission" | "getChannelByNumber">;
  readonly directory: Pick<TenantDirectory, "getDisplayNames">;
}

function cb(id: string | number, arg: string): string {
  return encodeCallbackData("st", id, arg);
}

function monthKey(value: string): MonthKey | null {
  const match = /^(\d{4})(\d{2})$/.exec(value);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year: Number(match[1]), month };
}

function monthStamp(month: MonthKey): string {
  return `${month.year}${String(month.month).padStart(2, "0")}`;
}

function shiftMonth(month: MonthKey, delta: number): MonthKey {
  const shifted = DateTime.fromObject({ year: month.year, month: month.month }).plus({
    months: delta,
  });
  return { year: shifted.year, month: shifted.month };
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
      // Expired cards are replaced by a fresh message.
    }
  }
  await ctx.reply(text, { reply_markup });
}

function numberText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US").format(value);
}

function moneyOrDash(value: number | null, locale: string): string {
  return value === null ? "—" : formatMoney(value, "RUB", locale);
}

function growthText(value: number | null): string {
  if (value === null) return "—";
  if (value < 0) return `−${Math.abs(value)}`;
  return `+${value}`;
}

function monthTitle(month: MonthKey, timezone: string, locale: string): string {
  return DateTime.fromObject({ year: month.year, month: month.month, day: 1 }, { zone: timezone })
    .setLocale(locale)
    .toFormat("LLLL yyyy");
}

/** `/statistic`: channel picker, monthly report, finance entries and the summary toggle. */
export function registerStatisticMenu(
  composer: Composer<BotContext>,
  deps: StatisticMenuDeps,
): void {
  async function listChannels(ctx: BotContext, tenant: TenantContext) {
    const channels = await deps.channels.listChannelsWithPermission(tenant, "view_stats");
    if (channels.length === 0) {
      await showMenu(ctx, ctx.t("analytics-no-channels"), {
        inline_keyboard: [mainMenuRow(ctx.t)],
      });
      return;
    }
    if (channels.length === 1 && channels[0]) {
      const channel = channels[0];
      await renderReport(ctx, tenant, channel, deps.reports.currentMonth(channel));
      return;
    }
    await showMenu(ctx, ctx.t("analytics-choose-channel"), {
      inline_keyboard: [
        ...channels.map((channel) => [
          { text: channel.title.slice(0, 55), callback_data: cb(channel.number, "c") },
        ]),
        mainMenuRow(ctx.t),
      ],
    });
  }

  async function reportExitRow(ctx: BotContext, tenant: TenantContext) {
    const channels = await deps.channels.listChannelsWithPermission(tenant, "view_stats");
    return channels.length > 1 ? backRow(ctx.t, cb(0, "h")) : mainMenuRow(ctx.t);
  }

  function currentReportRow(ctx: BotContext, channel: ChannelView) {
    return backRow(
      ctx.t,
      cb(channel.number, `m.${monthStamp(deps.reports.currentMonth(channel))}`),
    );
  }

  async function renderReport(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    month: MonthKey,
  ): Promise<void> {
    if (!deps.reports.isMonthAllowed(channel, month)) {
      await showMenu(ctx, ctx.t("analytics-month-out-of-range"), {
        inline_keyboard: [currentReportRow(ctx, channel)],
      });
      return;
    }
    const built = await deps.reports.build(tenant, channel.id, month);
    if (!built.ok) {
      await showMenu(ctx, ctx.t(built.error.messageKey, built.error.params as never), {
        inline_keyboard: [currentReportRow(ctx, channel)],
      });
      return;
    }
    const { report } = built.value;
    const names = await deps.directory.getDisplayNames(
      report.editors.map((editor) => editor.telegramUserId),
    );
    const editors = report.editors
      .map((editor) => ({
        ...editor,
        name: names.get(editor.telegramUserId) ?? `id${editor.telegramUserId}`,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, ctx.locale));
    const editorText =
      editors.length === 0
        ? "—"
        : editors
            .map((editor) =>
              ctx.t("analytics-editor-line", { name: editor.name, count: editor.count }),
            )
            .join("\n");
    const locale = ctx.locale;
    const money = (value: number) => formatMoney(value, "RUB", locale);
    const text = ctx.t("analytics-report", {
      channel: channel.title,
      month: monthTitle(month, channel.timezone, locale),
      members: report.membersEnd === null ? "—" : numberText(report.membersEnd, locale),
      growth: growthText(report.growth),
      total: report.posts.total,
      regular: report.posts.regular,
      ad: report.posts.ad,
      editors: editorText,
      adIncome: money(report.adIncomeMinor),
      avgPrice: moneyOrDash(report.avgPriceMinor, locale),
      extraIncome: money(report.extraIncomeMinor),
      expenses: money(report.expensesMinor),
      profit: money(report.profitMinor),
      costPerSubscriber: moneyOrDash(report.costPerSubscriberMinor, locale),
      unpaid: money(report.unpaidMinor),
      unpaidCount: report.unpaidCount,
    });

    const stamp = monthStamp(month);
    const previous = shiftMonth(month, -1);
    const next = shiftMonth(month, 1);
    const navigation: InlineKeyboardButton[] = [];
    if (deps.reports.isMonthAllowed(channel, previous)) {
      navigation.push({
        text: "‹",
        callback_data: cb(channel.number, `m.${monthStamp(previous)}`),
      });
    }
    if (deps.reports.isMonthAllowed(channel, next)) {
      navigation.push({ text: "›", callback_data: cb(channel.number, `m.${monthStamp(next)}`) });
    }
    const summaryEnabled = await deps.reports.isDailySummaryEnabled(
      tenant.tenantId,
      tenant.actorTelegramId,
    );
    const rows: InlineKeyboardButton[][] = [];
    if (navigation.length > 0) rows.push(navigation);
    rows.push([
      { text: ctx.t("analytics-btn-entries"), callback_data: cb(channel.number, `f.${stamp}`) },
    ]);
    rows.push([
      {
        text: ctx.t(summaryEnabled ? "analytics-btn-summary-on" : "analytics-btn-summary-off"),
        callback_data: cb(0, "ds"),
      },
    ]);
    rows.push(await reportExitRow(ctx, tenant));
    await showMenu(ctx, text, { inline_keyboard: rows });
  }

  async function renderEntries(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    month: MonthKey,
  ): Promise<void> {
    const range = deps.reports.monthRange(channel, month);
    const entries = await deps.finance.listMonth(tenant, channel.id, range.fromDate, range.toDate);
    if (!entries.ok) {
      await showMenu(ctx, ctx.t(entries.error.messageKey, entries.error.params as never), {
        inline_keyboard: [backRow(ctx.t, cb(channel.number, `m.${monthStamp(month)}`))],
      });
      return;
    }
    const title = ctx.t("analytics-entries-title", {
      month: monthTitle(month, channel.timezone, ctx.locale),
    });
    const rows = entries.value.slice(0, MAX_ENTRIES);
    const lines =
      rows.length === 0
        ? `${title}\n${ctx.t("analytics-entries-empty")}`
        : [
            title,
            ...rows.map((entry) =>
              ctx.t("analytics-entry-line", {
                number: entry.number,
                date: DateTime.fromISO(entry.date, { zone: "utc" }).toFormat("dd.MM.yyyy"),
                sign: entry.kind === "income" ? "+" : "−",
                amount: formatMoney(entry.amountMinor, "RUB", ctx.locale),
                category: ctx.t(`analytics-category-${entry.category}`),
              }),
            ),
          ].join("\n");
    await showMenu(ctx, lines, {
      inline_keyboard: [
        ...rows.map((entry) => [
          {
            text: ctx.t("analytics-btn-entry-delete", { number: entry.number }),
            callback_data: encodeCallbackData(
              "fe",
              entry.number,
              `d.${channel.number}.${monthStamp(month)}`,
            ),
          },
        ]),
        [
          {
            text: ctx.t("common-btn-back"),
            callback_data: cb(channel.number, `m.${monthStamp(month)}`),
          },
        ],
      ],
    });
  }

  async function channelByNumber(
    ctx: BotContext,
    tenant: TenantContext,
    rawNumber: string,
  ): Promise<ChannelView | null> {
    const number = Number(rawNumber);
    const channel = Number.isInteger(number)
      ? await deps.channels.getChannelByNumber(tenant, number)
      : null;
    if (!channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found"), show_alert: true });
      return null;
    }
    return channel;
  }

  composer.chatType("private").command("statistic", async (ctx) => {
    if (ctx.tenant) await listChannels(ctx, ctx.tenant);
  });

  composer.callbackQuery(ST_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const data = ctx.callbackQuery?.data ?? "";
    const match = ST_CALLBACK.exec(data);
    if (!match) return next();
    const [, channelId, action] = match as unknown as [string, string, string];

    if (channelId === "0" && action === "h") {
      await ctx.answerCallbackQuery();
      ctx.log.debug({ screen: "channel-list", origin: "statistics-report" }, "analytics back");
      await listChannels(ctx, tenant);
      return;
    }
    if (channelId === "0" && action === "ds") {
      const enabled = await deps.reports.isDailySummaryEnabled(
        tenant.tenantId,
        tenant.actorTelegramId,
      );
      await deps.reports.setDailySummaryEnabled(tenant.tenantId, tenant.actorTelegramId, !enabled);
      await ctx.answerCallbackQuery({
        text: ctx.t(!enabled ? "analytics-summary-enabled" : "analytics-summary-disabled"),
      });
      return;
    }
    if (channelId === "0") {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }

    const channel = await channelByNumber(ctx, tenant, channelId);
    if (!channel) return;
    if (action === "c") {
      await ctx.answerCallbackQuery();
      await renderReport(ctx, tenant, channel, deps.reports.currentMonth(channel));
      return;
    }
    const monthMatch = /^m\.(\d{6})$/.exec(action);
    if (monthMatch) {
      const month = monthKey(monthMatch[1] as string);
      if (!month || !deps.reports.isMonthAllowed(channel, month)) {
        await ctx.answerCallbackQuery({
          text: ctx.t("analytics-month-out-of-range"),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery();
      await renderReport(ctx, tenant, channel, month);
      return;
    }
    const entriesMatch = /^f\.(\d{6})$/.exec(action);
    if (entriesMatch) {
      const month = monthKey(entriesMatch[1] as string);
      if (!month || !deps.reports.isMonthAllowed(channel, month)) {
        await ctx.answerCallbackQuery({
          text: ctx.t("analytics-month-out-of-range"),
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery();
      await renderEntries(ctx, tenant, channel, month);
      return;
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
