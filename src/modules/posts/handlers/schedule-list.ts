import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import { DateTime } from "luxon";

import { backRow, mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { NoteRow } from "../schema.js";
import type { PostHandlerDeps } from "./composer.js";
import { showMenu } from "./post-menu.js";

export const PLAN_CALLBACK = /^sc\|(\d+)\|(\d+)$/;
const SNIPPET_LENGTH = 40;

const planCb = (channelNo: number, page: number) =>
  encodeCallbackData("sc", channelNo, String(page));

/** Note title, else the first 40 characters of the text on one line, else `[media]`. */
export function snippetOf(
  t: (key: string) => string,
  note: (Pick<NoteRow, "title"> & { content: PostContentJson }) | null,
): string {
  if (note?.title) return note.title;
  const text = note?.content.text.replace(/\s*\n\s*/g, " ").trim() ?? "";
  if (text === "") return t("posts-snippet-media");
  return text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text;
}

/** `/schedule`: the next 14 days of a channel, grouped by local day. */
export function registerScheduleList(composer: Composer<BotContext>, deps: PostHandlerDeps): void {
  const { queries, channels } = deps;

  async function renderChannels(ctx: BotContext, tenant: TenantContext): Promise<void> {
    const visible = await channels.listChannelsWithPermission(tenant, "create");
    const only = visible.length === 1 ? visible[0] : undefined;
    if (only) {
      await renderPlan(ctx, tenant, only.number, 0);
      return;
    }
    if (visible.length === 0) {
      await showMenu(ctx, ctx.t("channels-list-empty"), {
        inline_keyboard: [mainMenuRow(ctx.t)],
      });
      return;
    }
    await showMenu(ctx, ctx.t("posts-menu-schedule"), {
      inline_keyboard: [
        ...visible.map((channel) => [
          { text: channel.title, callback_data: planCb(channel.number, 0) },
        ]),
        mainMenuRow(ctx.t),
      ],
    });
  }

  async function renderPlan(
    ctx: BotContext,
    tenant: TenantContext,
    channelNo: number,
    page: number,
  ): Promise<void> {
    const plan = await queries.listPlan(tenant, channelNo, page);
    if (!plan) {
      await showMenu(ctx, ctx.t("channels-error-not-found"), {
        inline_keyboard: [mainMenuRow(ctx.t)],
      });
      return;
    }
    const { channel } = plan;
    const lines = [ctx.t("posts-plan-title", { channel: channel.title })];
    if (plan.items.length === 0) lines.push("", ctx.t("posts-plan-empty"));
    let currentDay = "";
    for (const { post, note } of plan.items) {
      if (!post.publishAt) continue;
      const local = DateTime.fromJSDate(post.publishAt, { zone: channel.timezone }).setLocale(
        ctx.locale,
      );
      const day = local.toFormat("yyyy-LL-dd");
      if (day !== currentDay) {
        lines.push("", `📅 ${local.toFormat("ccc, d LLL")}`);
        currentDay = day;
      }
      const marks = `${post.kind === "ad" ? "💰 " : ""}${post.options.pin ? "📌 " : ""}`;
      lines.push(
        `${local.toFormat("HH:mm")} · /post${post.number} · ${marks}${snippetOf(ctx.t, note)}`,
      );
    }
    const keyboard: InlineKeyboardButton[][] = [];
    if (plan.pages > 1) {
      const row: InlineKeyboardButton[] = [];
      if (plan.page > 0) row.push({ text: "‹", callback_data: planCb(channelNo, plan.page - 1) });
      row.push({
        text: ctx.t("posts-page", { page: plan.page + 1, pages: plan.pages }),
        callback_data: planCb(channelNo, plan.page),
      });
      if (plan.page < plan.pages - 1) {
        row.push({ text: "›", callback_data: planCb(channelNo, plan.page + 1) });
      }
      keyboard.push(row);
    }
    if (plan.items.length > 0) {
      keyboard.push([
        {
          text: ctx.t("posts-batch-button"),
          callback_data: encodeCallbackData("bm", channelNo, String(plan.page)),
        },
      ]);
    }
    const visible = await channels.listChannelsWithPermission(tenant, "create");
    keyboard.push(visible.length > 1 ? backRow(ctx.t, planCb(0, 0)) : mainMenuRow(ctx.t));
    await showMenu(ctx, lines.join("\n"), { inline_keyboard: keyboard });
  }

  composer.chatType("private").command("schedule", async (ctx) => {
    if (!ctx.tenant) return;
    await renderChannels(ctx, ctx.tenant);
  });

  composer.callbackQuery(PLAN_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const channelNo = Number(ctx.match[1]);
    if (channelNo === 0) {
      ctx.log.debug({ screen: "content-plan", origin: "channel-chooser" }, "posts back");
      await renderChannels(ctx, tenant);
    } else {
      await renderPlan(ctx, tenant, channelNo, Number(ctx.match[2]));
    }
  });
}
