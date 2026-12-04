import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import type { Redis } from "ioredis";
import { DateTime } from "luxon";

import {
  backRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import { DELETE_WINDOW_MINUTES } from "../models/post-lifecycle.js";
import { BATCH_LIMIT, createBatchSelection } from "../services/batch-selection.js";
import type { BatchAction, BatchResult, BatchService } from "../services/batch-service.js";
import type { PostQueryService } from "../services/post-query-service.js";
import type { BatchShiftConversationArg } from "./conversations/batch-shift-input.js";
import { BATCH_SHIFT_CONVERSATION } from "./conversations/batch-shift-input.js";
import { showMenu } from "./post-menu.js";
import { durationLabel } from "./post-settings-menu.js";

export const BATCH_PAGE_CALLBACK = /^bm\|(\d+)\|(\d+)$/;
export const BATCH_TOGGLE_CALLBACK = /^bt\|(\d+)\|(\d+)$/;
export const BATCH_ACTION_CALLBACK = /^ba\|(\d+)\|(.+)$/;
const TITLE_LENGTH = 24;

type T = BotContext["t"];

const pageCb = (channelNo: number, page: number) =>
  encodeCallbackData("bm", channelNo, String(page));
const actionCb = (channelNo: number, arg: string) => encodeCallbackData("ba", channelNo, arg);

/** `+1 h`, `−1 d`. */
export function shiftLabel(t: T, deltaMinutes: number): string {
  const sign = deltaMinutes < 0 ? "−" : "+";
  return sign + durationLabel(t, Math.abs(deltaMinutes));
}

/** `posts-batch-result` plus one line per skipped post. */
export function batchResultText(t: T, result: BatchResult): string {
  return [
    t("posts-batch-result", { changed: result.changed, skipped: result.skipped.length }),
    ...result.skipped.map((item) =>
      t(`posts-batch-skip-${item.reason.replaceAll("_", "-")}`, { postNo: item.postNo }),
    ),
  ].join("\n");
}

/** Parses `op.pin1`, `op.dl.1440`, `sh.-60`, `cx.y`; null for anything else. */
export function parseBatchArg(arg: string): BatchAction | null {
  const shift = /^sh\.(-?\d+)$/.exec(arg);
  if (shift) return { kind: "shift", deltaMinutes: Number(shift[1]) };
  if (arg === "cx.y") return { kind: "cancel" };
  switch (arg) {
    case "op.pin1":
      return { kind: "set-options", patch: { pin: true } };
    case "op.pin0":
      return { kind: "set-options", patch: { pin: false } };
    case "op.sil1":
      return { kind: "set-options", patch: { silent: true } };
    case "op.sil0":
      return { kind: "set-options", patch: { silent: false } };
    case "op.dl.0":
      return { kind: "set-options", patch: { deleteAfterMinutes: null } };
  }
  const del = /^op\.dl\.(\d+)$/.exec(arg);
  if (del) return { kind: "set-options", patch: { deleteAfterMinutes: Number(del[1]) } };
  return null;
}

export interface BatchMenuDeps {
  readonly batch: BatchService;
  readonly redis: Redis;
  readonly queries: Pick<PostQueryService, "listPlan" | "getCard">;
}

/** The batch-selection page; shared by batch actions and dialog cancellation. */
export async function renderBatchPage(
  ctx: BotConversationContext,
  deps: BatchMenuDeps,
  tenant: TenantContext,
  channelNo: number,
  page: number,
): Promise<void> {
  const plan = await deps.queries.listPlan(tenant, channelNo, page);
  if (!plan) {
    await showMenu(ctx, ctx.t("channels-error-not-found"), {
      inline_keyboard: [mainMenuRow(ctx.t)],
    });
    return;
  }
  const selected = new Set(
    await createBatchSelection(deps.redis, tenant.botId, tenant.actorTelegramId).list(),
  );
  const rows: InlineKeyboardButton[][] = [];
  for (const { post, note } of plan.items) {
    if (!post.publishAt) continue;
    const when = DateTime.fromJSDate(post.publishAt, { zone: plan.channel.timezone }).toFormat(
      "dd.LL HH:mm",
    );
    // Titles only: the post body never goes into buttons.
    const title = note?.title ? " · " + note.title.slice(0, TITLE_LENGTH) : "";
    rows.push([
      {
        text: `${selected.has(post.number) ? "✅" : "⬜"} ${when} /post${post.number}${title}`,
        callback_data: encodeCallbackData("bt", post.number, String(plan.page)),
      },
    ]);
  }
  if (plan.pages > 1) {
    const paging: InlineKeyboardButton[] = [];
    if (plan.page > 0) paging.push({ text: "‹", callback_data: pageCb(channelNo, plan.page - 1) });
    if (plan.page < plan.pages - 1) {
      paging.push({ text: "›", callback_data: pageCb(channelNo, plan.page + 1) });
    }
    rows.push(paging);
  }
  const shift = (delta: number) => ({
    text: shiftLabel(ctx.t, delta),
    callback_data: actionCb(channelNo, `sh.${delta}`),
  });
  rows.push(
    [shift(-60), shift(60), shift(-1440), shift(1440), shift(10080)],
    [{ text: ctx.t("posts-batch-shift-custom"), callback_data: actionCb(channelNo, "sh.c") }],
    [
      { text: ctx.t("posts-batch-pin-on"), callback_data: actionCb(channelNo, "op.pin1") },
      { text: ctx.t("posts-batch-pin-off"), callback_data: actionCb(channelNo, "op.pin0") },
    ],
    [
      {
        text: ctx.t("posts-batch-delete-after", { duration: durationLabel(ctx.t, 1440) }),
        callback_data: actionCb(channelNo, "op.dl.1440"),
      },
      {
        text: ctx.t("posts-batch-delete-after", {
          duration: durationLabel(ctx.t, DELETE_WINDOW_MINUTES),
        }),
        callback_data: actionCb(channelNo, `op.dl.${DELETE_WINDOW_MINUTES}`),
      },
      { text: ctx.t("posts-batch-delete-off"), callback_data: actionCb(channelNo, "op.dl.0") },
    ],
    [
      { text: ctx.t("posts-batch-silent-on"), callback_data: actionCb(channelNo, "op.sil1") },
      { text: ctx.t("posts-batch-silent-off"), callback_data: actionCb(channelNo, "op.sil0") },
    ],
    [
      { text: ctx.t("posts-batch-cancel"), callback_data: actionCb(channelNo, "cx") },
      { text: ctx.t("posts-batch-clear"), callback_data: actionCb(channelNo, "clr") },
    ],
    [{ text: ctx.t("posts-batch-done"), callback_data: actionCb(channelNo, "done") }],
  );
  const header = ctx.t("posts-batch-selected", { count: selected.size, limit: BATCH_LIMIT });
  await showMenu(ctx, `${ctx.t("posts-plan-title", { channel: plan.channel.title })}\n${header}`, {
    inline_keyboard: rows.filter((row) => row.length > 0),
  });
}

/** `bm|`, `bt|`, `ba|`: select several scheduled posts and change them together. */
export function registerBatchMenu(composer: Composer<BotContext>, deps: BatchMenuDeps): void {
  const selectionFor = (tenant: TenantContext) =>
    createBatchSelection(deps.redis, tenant.botId, tenant.actorTelegramId);

  const renderPage = (ctx: BotContext, tenant: TenantContext, channelNo: number, page: number) =>
    renderBatchPage(ctx, deps, tenant, channelNo, page);

  composer.callbackQuery(BATCH_PAGE_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    await ctx.answerCallbackQuery();
    await renderPage(ctx, tenant, Number(ctx.match[1]), Number(ctx.match[2]));
  });

  composer.callbackQuery(BATCH_TOGGLE_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const postNumber = Number(ctx.match[1]);
    const card = await deps.queries.getCard(tenant, postNumber);
    if (!card?.channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
      return;
    }
    const result = await selectionFor(tenant).toggle(postNumber);
    ctx.log.debug({ count: result.count }, "batch selection toggled");
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: ctx.t("posts-batch-limit", { limit: BATCH_LIMIT }),
        show_alert: true,
      });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderPage(ctx, tenant, card.channel.number, Number(ctx.match[2]));
  });

  composer.callbackQuery(BATCH_ACTION_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const channelNo = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    const selection = selectionFor(tenant);

    if (arg === "done") {
      await ctx.answerCallbackQuery();
      await showMenu(ctx, ctx.t("posts-menu-schedule"), {
        inline_keyboard: [
          [
            {
              text: ctx.t("posts-batch-done"),
              callback_data: encodeCallbackData("sc", channelNo, "0"),
            },
          ],
        ],
      });
      return;
    }
    if (arg === "clr") {
      await selection.clear();
      await ctx.answerCallbackQuery();
      await renderPage(ctx, tenant, channelNo, 0);
      return;
    }
    const selected = await selection.list();
    if (selected.length === 0) {
      await ctx.answerCallbackQuery({
        text: ctx.t("posts-batch-selected", { count: 0, limit: BATCH_LIMIT }),
        show_alert: true,
      });
      return;
    }
    if (arg === "cx") {
      await ctx.answerCallbackQuery();
      await showMenu(ctx, ctx.t("posts-batch-cancel-confirm", { count: selected.length }), {
        inline_keyboard: [
          [
            { text: ctx.t("common-btn-yes"), callback_data: actionCb(channelNo, "cx.y") },
            { text: ctx.t("common-btn-no"), callback_data: pageCb(channelNo, 0) },
          ],
        ],
      });
      return;
    }
    if (arg === "sh.c") {
      await ctx.answerCallbackQuery();
      const conversationArg: BatchShiftConversationArg = {
        channelNo,
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(BATCH_SHIFT_CONVERSATION, conversationArg);
      return;
    }
    const action = parseBatchArg(arg);
    if (!action) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    await ctx.answerCallbackQuery();
    const result = await deps.batch.apply(tenant, selected, action);
    await selection.clear();
    await ctx.reply(batchResultText(ctx.t, result), {
      reply_markup: { inline_keyboard: [backRow(ctx.t, pageCb(channelNo, 0))] },
    });
    await renderPage(ctx, tenant, channelNo, 0);
  });
}
