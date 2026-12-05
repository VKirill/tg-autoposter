import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";
import { DateTime } from "luxon";

import {
  backRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { ChannelView } from "../../channels/index.js";
import {
  calendarMonth,
  dayStrip,
  encodePickerArg,
  hourCells,
  initialPickerState,
  minuteCells,
  normalizeState,
  parsePickerArg,
  PICKER_MAX_AHEAD_MS,
  PICKER_MIN_LEAD_MS,
  resolveInstant,
  type PickerState,
} from "../models/time-picker.js";
import type { LoadedPost } from "../services/draft-service.js";
import type { PostHandlerDeps } from "./composer.js";
import {
  DATETIME_CONVERSATION,
  type DateTimeConversationArg,
  type ScheduleOrigin,
} from "./conversations.js";
import { formatWhen } from "./format.js";
import { renderPostCard } from "./post-card.js";
import {
  alertError,
  POST_CALLBACK,
  postCb,
  renderChannelChoice,
  renderDraftMenu,
  showMenu,
} from "./post-menu.js";
import { lifecycleSummary } from "./lifecycle-labels.js";

const HOURS_PER_ROW = 6;
const MINUTES_PER_ROW = 6;
const MAX_OCCUPANCY_TIMES = 6;

const originSuffix = (origin: ScheduleOrigin) => (origin === "card" ? ".c" : "");
const withOrigin = (arg: string, origin: ScheduleOrigin) => `${arg}${originSuffix(origin)}`;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isDraftLike(post: LoadedPost["post"]): boolean {
  return post.status === "draft" || post.status === "failed" || post.status === "cancelled";
}

function inferOrigin(post: LoadedPost["post"]): ScheduleOrigin {
  return isDraftLike(post) ? "menu" : "card";
}

function backTarget(postNumber: number, origin: ScheduleOrigin): string {
  return postCb(postNumber, origin === "card" ? "card" : "menu");
}

function openCardKeyboard(ctx: BotConversationContext, postNumber: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: ctx.t("posts-lifecycle-open-post"), callback_data: postCb(postNumber, "card") }],
    ],
  };
}

function formatRelative(instant: Date, nowMs: number, locale: string, timezone: string): string {
  const base = DateTime.fromMillis(nowMs, { zone: timezone });
  const chosenDt = DateTime.fromJSDate(instant, { zone: timezone });
  return chosenDt.toRelative({ base, locale }) ?? "";
}

function isWithinBounds(instant: Date | null, nowMs: number): instant is Date {
  if (!instant) return false;
  const ms = instant.getTime();
  return ms > nowMs + PICKER_MIN_LEAD_MS && ms <= nowMs + PICKER_MAX_AHEAD_MS;
}

/** Restores the screen the free-text date/time dialog was opened from. */
export async function renderScheduleConversationOrigin(
  ctx: BotConversationContext,
  deps: PostHandlerDeps,
  tenant: TenantContext,
  postId: string,
  origin: ScheduleOrigin,
): Promise<void> {
  const loaded = await deps.drafts.loadPost(tenant, postId);
  if (!loaded) {
    await showMenu(ctx, ctx.t("posts-error-not-found"), {
      inline_keyboard: [mainMenuRow(ctx.t)],
    });
    return;
  }
  if (origin === "menu" && isDraftLike(loaded.post)) {
    await renderDraftMenu(ctx, deps, loaded);
    return;
  }
  await renderPostCard(ctx, deps, tenant, loaded.post.number);
}

/** Publish now, date and time buttons, free-text date, next free slot. */
export function registerSchedulePicker(
  composer: Composer<BotContext>,
  deps: PostHandlerDeps,
): void {
  const { drafts, schedule } = deps;
  const log = deps.logger.child({ component: "schedule-picker" });

  async function afterScheduled(
    ctx: BotContext,
    tenant: TenantContext,
    result: Awaited<ReturnType<typeof schedule.scheduleAt>>,
  ): Promise<void> {
    if (!result.ok) {
      await alertError(ctx, result.error);
      return;
    }
    await ctx.answerCallbackQuery();
    await showMenu(ctx, await deps.scheduledText(ctx.locale, result.value, tenant), {
      inline_keyboard: openCardKeyboard(ctx, result.value.number).inline_keyboard,
    });
  }

  function buildDayStripRow(
    ctx: BotContext,
    n: number,
    state: PickerState,
    nowMs: number,
    timezone: string,
    origin: ScheduleOrigin,
  ): InlineKeyboardButton[] {
    return dayStrip(state, nowMs, timezone).map((item) => {
      const dt = DateTime.fromFormat(item.date, "yyyyLLdd", { zone: timezone }).setLocale(
        ctx.locale,
      );
      const label = dt.toFormat("ccc, dd LLL");
      let text = label;
      if (item.selected) {
        text = `✅ ${label}`;
      } else if (item.arrow === "left") {
        text = `← ${label}`;
      } else if (item.arrow === "right") {
        text = `${label} →`;
      }
      const nextState = normalizeState({ ...state, date: item.date }, nowMs, timezone);
      return {
        text,
        callback_data: postCb(n, withOrigin(encodePickerArg(nextState), origin)),
      };
    });
  }

  async function buildOccupancyLine(
    ctx: BotContext,
    tenant: TenantContext,
    loaded: LoadedPost,
    channel: ChannelView,
    date: string,
  ): Promise<string> {
    const dayStart = DateTime.fromFormat(date, "yyyyLLdd", { zone: channel.timezone }).startOf(
      "day",
    );
    const dayEnd = dayStart.plus({ days: 1 });
    const occupancy = await deps.queries.dayOccupancy(
      tenant,
      channel.id,
      dayStart.toJSDate(),
      dayEnd.toJSDate(),
      loaded.post.id,
    );
    const dateLabel = dayStart.setLocale(ctx.locale).toFormat("d LLL yyyy");
    if (occupancy.count === 0) {
      return ctx.t("posts-picker-day-empty", { channel: channel.title, date: dateLabel });
    }
    const formatted = occupancy.times
      .slice(0, MAX_OCCUPANCY_TIMES)
      .map((t) => DateTime.fromJSDate(t, { zone: channel.timezone }).toFormat("HH:mm"))
      .join(", ");
    const times = occupancy.count > MAX_OCCUPANCY_TIMES ? `${formatted} …` : formatted;
    return ctx.t("posts-picker-day-busy", {
      channel: channel.title,
      date: dateLabel,
      count: occupancy.count,
      times,
    });
  }

  async function renderPicker(
    ctx: BotContext,
    tenant: TenantContext,
    loaded: LoadedPost,
    channel: ChannelView,
    state: PickerState,
    origin: ScheduleOrigin,
  ): Promise<void> {
    const n = loaded.post.number;
    const nowMs = deps.clock.nowMs();
    const tz = channel.timezone;

    log.debug(
      {
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        postNo: n,
        view: state.view,
        date: state.date,
        hour: state.hour,
        minute: state.minute,
        origin,
      },
      "schedule picker view",
    );

    const chosenInstant =
      state.hour !== null ? resolveInstant(state.date, state.hour, state.minute, tz) : null;
    const canApply = state.hour !== null && isWithinBounds(chosenInstant, nowMs);
    const applyCb =
      state.hour !== null
        ? postCb(n, withOrigin(`ka.${state.date}.${pad2(state.hour)}${pad2(state.minute)}`, origin))
        : "";

    const bottomRow: InlineKeyboardButton[] = [
      ...backRow(ctx.t, backTarget(n, origin)),
      ...(canApply ? [{ text: ctx.t("posts-picker-apply"), callback_data: applyCb }] : []),
    ];

    if (state.view === "minutes" && state.hour !== null && chosenInstant) {
      const relative = formatRelative(chosenInstant, nowMs, ctx.locale, tz);
      const text = ctx.t("posts-picker-chosen", {
        when: formatWhen(chosenInstant, ctx.locale, tz),
        relative,
      });

      const cells = minuteCells(state.date, state.hour, nowMs, tz);
      const minuteRows: InlineKeyboardButton[][] = [];
      for (let i = 0; i < cells.length; i += MINUTES_PER_ROW) {
        minuteRows.push(
          cells.slice(i, i + MINUTES_PER_ROW).map((cell) => {
            if (!cell.selectable) {
              return { text: "•", callback_data: postCb(n, "nop") };
            }
            const nextState: PickerState = { ...state, minute: cell.minute, view: "minutes" };
            return {
              text: state.minute === cell.minute ? `✅ ${pad2(cell.minute)}` : pad2(cell.minute),
              callback_data: postCb(n, withOrigin(encodePickerArg(nextState), origin)),
            };
          }),
        );
      }

      const rows: InlineKeyboardButton[][] = [
        [
          {
            text: ctx.t("posts-picker-show-calendar"),
            callback_data: postCb(
              n,
              withOrigin(
                encodePickerArg({ ...state, view: "calendar", month: state.date.slice(0, 6) }),
                origin,
              ),
            ),
          },
        ],
        buildDayStripRow(ctx, n, state, nowMs, tz, origin),
        [
          {
            text: ctx.t("posts-picker-hours-collapsed", { hour: pad2(state.hour) }),
            callback_data: postCb(
              n,
              withOrigin(encodePickerArg({ ...state, view: "hours" }), origin),
            ),
          },
        ],
        [
          {
            text: ctx.t("posts-picker-minutes-divider", { minute: pad2(state.minute) }),
            callback_data: postCb(n, "nop"),
          },
        ],
        ...minuteRows,
        [
          {
            text: ctx.t("posts-picker-manual"),
            callback_data: postCb(n, withOrigin("dt", origin)),
          },
        ],
        bottomRow,
      ];

      await showMenu(ctx, text, { inline_keyboard: rows });
      return;
    }

    if (state.view === "calendar") {
      const cal = calendarMonth(state.month ?? state.date.slice(0, 6), state.date, nowMs, tz);
      const monthTitle = DateTime.fromFormat(cal.month, "yyyyLL", { zone: tz })
        .setLocale(ctx.locale)
        .toFormat("LLLL, yyyy");

      const text =
        canApply && chosenInstant
          ? ctx.t("posts-picker-chosen", {
              when: formatWhen(chosenInstant, ctx.locale, tz),
              relative: formatRelative(chosenInstant, nowMs, ctx.locale, tz),
            })
          : `${await buildOccupancyLine(ctx, tenant, loaded, channel, state.date)}\n${ctx.t(
              "posts-picker-hint",
              { timezone: tz },
            )}`;

      const weekRows: InlineKeyboardButton[][] = cal.weeks.map((week) =>
        week.map((cell) => {
          if (!cell.selectable) {
            return { text: "・", callback_data: postCb(n, "nop") };
          }
          const nextState = normalizeState(
            { ...state, date: cell.date, view: "calendar", month: cal.month },
            nowMs,
            tz,
          );
          return {
            text: cell.selected ? `✅ ${cell.day}` : String(cell.day),
            callback_data: postCb(n, withOrigin(encodePickerArg(nextState), origin)),
          };
        }),
      );

      const rows: InlineKeyboardButton[][] = [
        [
          {
            text: ctx.t("posts-picker-hide-calendar"),
            callback_data: postCb(
              n,
              withOrigin(
                encodePickerArg({ ...state, view: state.hour === null ? "hours" : "minutes" }),
                origin,
              ),
            ),
          },
        ],
        [
          cal.canPrev
            ? {
                text: "←",
                callback_data: postCb(
                  n,
                  withOrigin(
                    encodePickerArg({ ...state, view: "calendar", month: cal.prevMonth }),
                    origin,
                  ),
                ),
              }
            : { text: "・", callback_data: postCb(n, "nop") },
          { text: monthTitle, callback_data: postCb(n, "nop") },
          cal.canNext
            ? {
                text: "→",
                callback_data: postCb(
                  n,
                  withOrigin(
                    encodePickerArg({ ...state, view: "calendar", month: cal.nextMonth }),
                    origin,
                  ),
                ),
              }
            : { text: "・", callback_data: postCb(n, "nop") },
        ],
        ...weekRows,
        [
          state.hour !== null
            ? {
                text: ctx.t("posts-picker-hours-collapsed", { hour: pad2(state.hour) }),
                callback_data: postCb(
                  n,
                  withOrigin(encodePickerArg({ ...state, view: "hours" }), origin),
                ),
              }
            : {
                text: ctx.t("posts-picker-choose-hour-btn"),
                callback_data: postCb(
                  n,
                  withOrigin(encodePickerArg({ ...state, view: "hours" }), origin),
                ),
              },
        ],
        ...(state.hour !== null
          ? [
              [
                {
                  text: ctx.t("posts-picker-minutes-collapsed", { minute: pad2(state.minute) }),
                  callback_data: postCb(
                    n,
                    withOrigin(encodePickerArg({ ...state, view: "minutes" }), origin),
                  ),
                },
              ],
            ]
          : []),
        bottomRow,
      ];

      await showMenu(ctx, text, { inline_keyboard: rows });
      return;
    }

    // Hours view (default)
    const occupancyLine = await buildOccupancyLine(ctx, tenant, loaded, channel, state.date);
    const text = `${occupancyLine}\n${ctx.t("posts-picker-hint", { timezone: tz })}`;

    const hCells = hourCells(state.date, nowMs, tz);
    const hourRows: InlineKeyboardButton[][] = [];
    for (let i = 0; i < hCells.length; i += HOURS_PER_ROW) {
      hourRows.push(
        hCells.slice(i, i + HOURS_PER_ROW).map((cell) => {
          if (!cell.selectable) {
            return { text: "•", callback_data: postCb(n, "nop") };
          }
          const nextState = normalizeState(
            { ...state, hour: cell.hour, view: "minutes" },
            nowMs,
            tz,
          );
          return {
            text: state.hour === cell.hour ? `✅ ${pad2(cell.hour)}` : pad2(cell.hour),
            callback_data: postCb(n, withOrigin(encodePickerArg(nextState), origin)),
          };
        }),
      );
    }

    const rows: InlineKeyboardButton[][] = [
      [
        {
          text: ctx.t("posts-picker-show-calendar"),
          callback_data: postCb(
            n,
            withOrigin(
              encodePickerArg({ ...state, view: "calendar", month: state.date.slice(0, 6) }),
              origin,
            ),
          ),
        },
      ],
      buildDayStripRow(ctx, n, state, nowMs, tz, origin),
      [{ text: ctx.t("posts-picker-choose-hour"), callback_data: postCb(n, "nop") }],
      ...hourRows,
      ...(state.hour !== null
        ? [
            [
              {
                text: ctx.t("posts-picker-choose-minutes"),
                callback_data: postCb(
                  n,
                  withOrigin(encodePickerArg({ ...state, view: "minutes" }), origin),
                ),
              },
            ],
          ]
        : []),
      [{ text: ctx.t("posts-picker-manual"), callback_data: postCb(n, withOrigin("dt", origin)) }],
      bottomRow,
    ];

    await showMenu(ctx, text, { inline_keyboard: rows });
  }

  async function renderConfirmation(
    ctx: BotContext,
    tenant: TenantContext,
    loaded: LoadedPost,
    channel: ChannelView,
    date: string,
    hour: number,
    minute: number,
    instant: Date,
    origin: ScheduleOrigin,
  ): Promise<void> {
    const n = loaded.post.number;
    const nowMs = deps.clock.nowMs();
    const tz = channel.timezone;
    const relative = formatRelative(instant, nowMs, ctx.locale, tz);

    log.debug(
      {
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        postNo: n,
        at: instant.toISOString(),
        origin,
      },
      "schedule picker confirm",
    );

    const settingLines = lifecycleSummary(ctx.t, loaded.post.options);

    const baseText = ctx.t("posts-picker-confirm", {
      channel: channel.title,
      relative,
      when: formatWhen(instant, ctx.locale, tz),
    });
    const text =
      settingLines.length > 0
        ? `${baseText}\n${ctx.t("posts-picker-confirm-settings")}\n${settingLines.join("\n")}`
        : baseText;

    const editCb = postCb(
      n,
      withOrigin(encodePickerArg({ date, hour, minute, view: "minutes" }), origin),
    );
    const yesCb = postCb(n, withOrigin(`t.${date}.${pad2(hour)}${pad2(minute)}`, origin));

    await showMenu(ctx, text, {
      inline_keyboard: [
        [{ text: ctx.t("posts-picker-make-changes"), callback_data: editCb }],
        [{ text: ctx.t("posts-picker-confirm-yes"), callback_data: yesCb }],
      ],
    });
  }

  composer.callbackQuery(POST_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    const number = Number(ctx.match[1]);
    const rawArg = ctx.match[2] ?? "";
    if (!tenant || number === 0) return next();

    const arg = rawArg.endsWith(".c") ? rawArg.slice(0, -2) : rawArg;
    if (arg === "nop") {
      await ctx.answerCallbackQuery();
      return;
    }

    const loaded = await drafts.loadPostByNumber(tenant, number);
    if (!loaded) return next();
    const postId = loaded.post.id;
    const inferredOrigin = inferOrigin(loaded.post);
    const origin = rawArg.endsWith(".c") ? "card" : inferredOrigin;

    const chosen = /^chs\.(\d+)$/.exec(arg);
    if (chosen) {
      const result = await schedule.chooseChannel(tenant, postId, Number(chosen[1]));
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      const reloaded = await drafts.loadPost(tenant, postId);
      if (reloaded) await renderDraftMenu(ctx, deps, reloaded);
      return;
    }

    const channel = loaded.channel;
    const needsChannel =
      ["now", "nowok", "sch", "dt", "slot"].includes(arg) || /^(?:d|t|k|kc|ka)\./.test(arg);
    if (needsChannel && !channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-channel-missing") });
      await renderChannelChoice(ctx, deps, tenant, loaded);
      return;
    }

    if (arg.startsWith("d.") && channel) {
      const dayMatch = /^d\.(\d{8})$/.exec(arg);
      if (
        !dayMatch?.[1] ||
        !DateTime.fromFormat(dayMatch[1], "yyyyLLdd", { zone: channel.timezone }).isValid
      ) {
        log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: number, arg: rawArg },
          "schedule picker arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      await ctx.answerCallbackQuery();
      const state = normalizeState(
        { date: dayMatch[1], hour: null, minute: 0, view: "hours" },
        deps.clock.nowMs(),
        channel.timezone,
      );
      await renderPicker(ctx, tenant, loaded, channel, state, origin);
      return;
    }

    if ((arg.startsWith("k.") || arg.startsWith("kc.")) && channel) {
      const parsed = parsePickerArg(arg);
      if (!parsed) {
        log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: number, arg: rawArg },
          "schedule picker arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      await ctx.answerCallbackQuery();
      const state = normalizeState(parsed, deps.clock.nowMs(), channel.timezone);
      await renderPicker(ctx, tenant, loaded, channel, state, origin);
      return;
    }

    if (arg.startsWith("ka.") && channel) {
      const kaMatch = /^ka\.(\d{8})\.(\d{4})$/.exec(arg);
      if (!kaMatch?.[1] || !kaMatch[2]) {
        log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: number, arg: rawArg },
          "schedule picker arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      const date = kaMatch[1];
      const hour = Number(kaMatch[2].slice(0, 2));
      const minute = Number(kaMatch[2].slice(2));
      const nowMs = deps.clock.nowMs();
      const instant = resolveInstant(date, hour, minute, channel.timezone);
      if (!instant) {
        log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: number, arg: rawArg },
          "schedule picker arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        const fallback = normalizeState(
          { date, hour: null, minute: 0, view: "hours" },
          nowMs,
          channel.timezone,
        );
        await renderPicker(ctx, tenant, loaded, channel, fallback, origin);
        return;
      }
      if (instant.getTime() <= nowMs + PICKER_MIN_LEAD_MS) {
        await ctx.answerCallbackQuery({ text: ctx.t("posts-error-in-past"), show_alert: true });
        const fallback = normalizeState(
          { date, hour, minute, view: "minutes" },
          nowMs,
          channel.timezone,
        );
        await renderPicker(ctx, tenant, loaded, channel, fallback, origin);
        return;
      }
      if (instant.getTime() > nowMs + PICKER_MAX_AHEAD_MS) {
        await ctx.answerCallbackQuery({ text: ctx.t("posts-error-too-far"), show_alert: true });
        const fallback = normalizeState(
          { date, hour, minute, view: "minutes" },
          nowMs,
          channel.timezone,
        );
        await renderPicker(ctx, tenant, loaded, channel, fallback, origin);
        return;
      }
      await ctx.answerCallbackQuery();
      await renderConfirmation(ctx, tenant, loaded, channel, date, hour, minute, instant, origin);
      return;
    }

    if (arg.startsWith("t.") && channel) {
      const timeMatch = /^t\.(\d{8})\.(\d{4})$/.exec(arg);
      if (!timeMatch?.[1] || !timeMatch[2]) {
        log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: number, arg: rawArg },
          "schedule picker arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      const hour = Number(timeMatch[2].slice(0, 2));
      const minute = Number(timeMatch[2].slice(2));
      const instant = resolveInstant(timeMatch[1], hour, minute, channel.timezone);
      if (!instant) {
        log.warn(
          { tenantId: tenant.tenantId, botId: tenant.botId, postNo: number, arg: rawArg },
          "schedule picker arg rejected",
        );
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      await afterScheduled(ctx, tenant, await schedule.scheduleAt(tenant, postId, instant));
      return;
    }

    switch (arg) {
      case "now":
        await ctx.answerCallbackQuery();
        await showMenu(
          ctx,
          ctx.t("posts-confirm-publish-now", { number, channel: channel?.title ?? "" }),
          {
            inline_keyboard: [
              [
                {
                  text: ctx.t("common-btn-confirm"),
                  callback_data: postCb(number, withOrigin("nowok", origin)),
                },
                { text: ctx.t("common-btn-cancel"), callback_data: backTarget(number, origin) },
              ],
            ],
          },
        );
        return;
      case "nowok": {
        const result = await schedule.publishNow(tenant, postId);
        if (!result.ok) {
          await alertError(ctx, result.error);
          return;
        }
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t("posts-publishing"), openCardKeyboard(ctx, number));
        return;
      }
      case "sch": {
        await ctx.answerCallbackQuery();
        if (!channel) return;
        const state = initialPickerState(
          loaded.post.publishAt,
          deps.clock.nowMs(),
          channel.timezone,
        );
        await renderPicker(ctx, tenant, loaded, channel, state, origin);
        return;
      }
      case "dt": {
        if (!channel) return;
        await ctx.answerCallbackQuery();
        const conversationArg: DateTimeConversationArg = {
          postId,
          postNumber: number,
          origin,
          locale: ctx.locale,
          tenantId: tenant.tenantId,
          botId: tenant.botId,
          actorTelegramId: tenant.actorTelegramId,
          role: tenant.role,
          timezone: channel.timezone,
        };
        await ctx.conversation.enter(DATETIME_CONVERSATION, conversationArg);
        return;
      }
      case "slot":
        await afterScheduled(ctx, tenant, await schedule.scheduleNextSlot(tenant, postId));
        return;
      default:
        await next();
    }
  });
}
