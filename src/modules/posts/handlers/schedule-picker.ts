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
import type { LoadedPost } from "../services/draft-service.js";
import type { PostHandlerDeps } from "./composer.js";
import {
  DATETIME_CONVERSATION,
  type DateTimeConversationArg,
  type ScheduleOrigin,
} from "./conversations.js";
import { renderPostCard } from "./post-card.js";
import {
  alertError,
  POST_CALLBACK,
  postCb,
  renderChannelChoice,
  renderDraftMenu,
  showMenu,
} from "./post-menu.js";

const DAYS_AHEAD = 7;
const QUICK_TIMES = ["0900", "1000", "1100", "1200", "1300", "1500", "1800", "2000", "2100"];
const TIMES_PER_ROW = 4;
/** Hide a quick time that is this close to now (matches the service's minimum lead). */
const MIN_LEAD_MS = 30_000;

const originSuffix = (origin: ScheduleOrigin) => (origin === "card" ? ".c" : "");
const withOrigin = (arg: string, origin: ScheduleOrigin) => `${arg}${originSuffix(origin)}`;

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

  async function renderDays(
    ctx: BotContext,
    loaded: LoadedPost,
    channel: ChannelView,
    origin: ScheduleOrigin,
  ): Promise<void> {
    const n = loaded.post.number;
    const today = DateTime.fromMillis(deps.clock.nowMs(), { zone: channel.timezone }).startOf(
      "day",
    );
    const buttons: InlineKeyboardButton[] = [];
    for (let offset = 0; offset < DAYS_AHEAD; offset += 1) {
      const day = today.plus({ days: offset });
      const label =
        offset === 0
          ? ctx.t("posts-day-today")
          : offset === 1
            ? ctx.t("posts-day-tomorrow")
            : day.setLocale(ctx.locale).toFormat("ccc dd.LL");
      buttons.push({
        text: label,
        callback_data: postCb(n, withOrigin(`d.${day.toFormat("yyyyLLdd")}`, origin)),
      });
    }
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += TIMES_PER_ROW) {
      rows.push(buttons.slice(index, index + TIMES_PER_ROW));
    }
    rows.push([
      {
        text: ctx.t("posts-btn-other-datetime"),
        callback_data: postCb(n, withOrigin("dt", origin)),
      },
    ]);
    rows.push(backRow(ctx.t, backTarget(n, origin)));
    await showMenu(ctx, ctx.t("posts-choose-date"), { inline_keyboard: rows });
  }

  async function renderTimes(
    ctx: BotContext,
    loaded: LoadedPost,
    channel: ChannelView,
    date: string,
    origin: ScheduleOrigin,
  ): Promise<void> {
    const n = loaded.post.number;
    const day = DateTime.fromFormat(date, "yyyyLLdd", { zone: channel.timezone });
    if (!day.isValid) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    const limit = deps.clock.nowMs() + MIN_LEAD_MS;
    const buttons = QUICK_TIMES.filter((time) => {
      const at = day.set({ hour: Number(time.slice(0, 2)), minute: Number(time.slice(2)) });
      return at.toMillis() > limit;
    }).map((time) => ({
      text: `${time.slice(0, 2)}:${time.slice(2)}`,
      callback_data: postCb(n, withOrigin(`t.${date}.${time}`, origin)),
    }));
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += TIMES_PER_ROW) {
      rows.push(buttons.slice(index, index + TIMES_PER_ROW));
    }
    rows.push([
      { text: ctx.t("posts-btn-other-time"), callback_data: postCb(n, withOrigin("dt", origin)) },
    ]);
    rows.push(backRow(ctx.t, postCb(n, withOrigin("sch", origin))));
    await ctx.answerCallbackQuery();
    await showMenu(ctx, ctx.t("posts-choose-time", { timezone: channel.timezone }), {
      inline_keyboard: rows,
    });
  }

  composer.callbackQuery(POST_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    const number = Number(ctx.match[1]);
    const rawArg = ctx.match[2] ?? "";
    if (!tenant || number === 0) return next();
    const loaded = await drafts.loadPostByNumber(tenant, number);
    if (!loaded) return next();
    const postId = loaded.post.id;
    const arg = /^(now|nowok|sch|dt)\.c$/.test(rawArg) ? rawArg.slice(0, -2) : rawArg;
    const inferredOrigin = inferOrigin(loaded.post);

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
    const needsChannel = ["now", "nowok", "sch", "dt", "slot"].includes(arg) || /^[dt]\./.test(arg);
    if (needsChannel && !channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-channel-missing") });
      await renderChannelChoice(ctx, deps, tenant, loaded);
      return;
    }

    const day = /^d\.(\d{8})(\.c)?$/.exec(rawArg);
    const time = /^t\.(\d{8})\.(\d{4})(\.c)?$/.exec(rawArg);
    if (day?.[1] && channel) {
      const origin = day[2] ? "card" : inferredOrigin;
      await renderTimes(ctx, loaded, channel, day[1], origin);
      return;
    }
    if (time?.[1] && time[2] && channel) {
      const at = DateTime.fromFormat(`${time[1]}${time[2]}`, "yyyyLLddHHmm", {
        zone: channel.timezone,
      });
      if (!at.isValid) {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
        return;
      }
      await afterScheduled(ctx, tenant, await schedule.scheduleAt(tenant, postId, at.toJSDate()));
      return;
    }

    const origin = rawArg.endsWith(".c") ? "card" : inferredOrigin;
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
      case "sch":
        await ctx.answerCallbackQuery();
        if (channel) await renderDays(ctx, loaded, channel, origin);
        return;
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
