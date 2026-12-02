import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import { DateTime } from "luxon";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { ChannelView } from "../../channels/index.js";
import type { LoadedPost } from "../services/draft-service.js";
import type { PostHandlerDeps } from "./composer.js";
import { DATETIME_CONVERSATION, type DateTimeConversationArg } from "./conversations.js";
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
      inline_keyboard: [],
    });
  }

  async function renderDays(
    ctx: BotContext,
    loaded: LoadedPost,
    channel: ChannelView,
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
      buttons.push({ text: label, callback_data: postCb(n, `d.${day.toFormat("yyyyLLdd")}`) });
    }
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += TIMES_PER_ROW) {
      rows.push(buttons.slice(index, index + TIMES_PER_ROW));
    }
    rows.push([{ text: ctx.t("posts-btn-other-datetime"), callback_data: postCb(n, "dt") }]);
    rows.push([{ text: ctx.t("common-btn-back"), callback_data: postCb(n, "menu") }]);
    await showMenu(ctx, ctx.t("posts-choose-date"), { inline_keyboard: rows });
  }

  async function renderTimes(
    ctx: BotContext,
    loaded: LoadedPost,
    channel: ChannelView,
    date: string,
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
      callback_data: postCb(n, `t.${date}.${time}`),
    }));
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += TIMES_PER_ROW) {
      rows.push(buttons.slice(index, index + TIMES_PER_ROW));
    }
    rows.push([{ text: ctx.t("posts-btn-other-time"), callback_data: postCb(n, "dt") }]);
    rows.push([{ text: ctx.t("common-btn-back"), callback_data: postCb(n, "sch") }]);
    await ctx.answerCallbackQuery();
    await showMenu(ctx, ctx.t("posts-choose-time", { timezone: channel.timezone }), {
      inline_keyboard: rows,
    });
  }

  composer.callbackQuery(POST_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    if (!tenant || number === 0) return next();
    const loaded = await drafts.loadPostByNumber(tenant, number);
    if (!loaded) return next();
    const postId = loaded.post.id;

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

    const day = /^d\.(\d{8})$/.exec(arg);
    const time = /^t\.(\d{8})\.(\d{4})$/.exec(arg);
    if (day?.[1] && channel) {
      await renderTimes(ctx, loaded, channel, day[1]);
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

    switch (arg) {
      case "now":
        await ctx.answerCallbackQuery();
        await showMenu(
          ctx,
          ctx.t("posts-confirm-publish-now", { number, channel: channel?.title ?? "" }),
          {
            inline_keyboard: [
              [
                { text: ctx.t("common-btn-confirm"), callback_data: postCb(number, "nowok") },
                { text: ctx.t("common-btn-cancel"), callback_data: postCb(number, "menu") },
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
        await showMenu(ctx, ctx.t("posts-publishing"), { inline_keyboard: [] });
        return;
      }
      case "sch":
        await ctx.answerCallbackQuery();
        if (channel) await renderDays(ctx, loaded, channel);
        return;
      case "dt": {
        if (!channel) return;
        await ctx.answerCallbackQuery();
        const conversationArg: DateTimeConversationArg = {
          postId,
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
