import type { Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import {
  backRow,
  cancelRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { PostCard } from "../services/post-query-service.js";
import { messageLink } from "../services/post-notifier.js";
import type { PostHandlerDeps } from "./composer.js";
import {
  postViewOf,
  type PostView,
  type Translate as ContributionTranslate,
} from "../services/publish-hooks.js";
import { formatWhen } from "./format.js";
import { lifecycleButtons } from "./lifecycle-labels.js";
import { ruleText } from "./repeat-menu.js";
import {
  alertError,
  buildDraftKeyboard,
  POST_CALLBACK,
  postCb,
  settingsButton,
  showMenu,
} from "./post-menu.js";

export const POST_COMMAND = /^\/post(\d+)(?:@\w+)?$/;

function optionsLine(ctx: BotConversationContext, card: PostCard): string {
  const { options } = card.post;
  const parts = [
    options.silent ? "🔕" : null,
    options.protect ? "🔒" : null,
    typeof options.topicThreadId === "number" ? `# ${options.topicThreadId}` : null,
    options.pin ? "📌" : null,
  ].filter((part): part is string => part !== null);
  const lines = parts.length === 0 ? [] : [parts.join(" · ")];
  if (options.repeat) {
    lines.push(ctx.t("posts-repeat-summary", { rule: ruleText(ctx.t, options.repeat) }));
  }
  if (card.parentNumber !== null) {
    lines.push(ctx.t("posts-repeat-child-of", { parentNo: card.parentNumber }));
  }
  return lines.length === 0 ? "" : `\n${lines.join("\n")}`;
}

function cardText(ctx: BotConversationContext, card: PostCard): string {
  const { post, channel, note } = card;
  const at = post.publishedAt ?? post.publishAt;
  const error =
    (post.status === "failed" || post.status === "unknown") && post.lastErrorCode
      ? `\n❌ ${ctx.t(`posts-fail-${post.lastErrorCode}`)}`
      : "";
  return ctx.t("posts-card", {
    number: post.number,
    status: ctx.t(`posts-status-${post.status}`),
    channel: channel?.title ?? ctx.t("posts-channel-none"),
    when: at ? formatWhen(at, ctx.locale, channel?.timezone ?? "UTC") : "—",
    editor: card.editor,
    kind: ctx.t(`posts-kind-${post.kind}`),
    note: note ? String(note.number) : "—",
    options: optionsLine(ctx, card),
    error,
  });
}

function cardKeyboard(ctx: BotConversationContext, card: PostCard): InlineKeyboardMarkup {
  const { post, channel } = card;
  const n = post.number;
  const rows: InlineKeyboardButton[][] = [];
  switch (post.status) {
    case "draft":
    case "failed":
    case "cancelled":
      rows.push(...buildDraftKeyboard(ctx.t, post, channel, "card").inline_keyboard);
      break;
    case "scheduled":
      rows.push(
        lifecycleButtons(ctx.t, n, post.options, "card"),
        [
          { text: `🗓 ${ctx.t("posts-btn-reschedule")}`, callback_data: postCb(n, "sch.c") },
          { text: `🚀 ${ctx.t("posts-btn-publish-now")}`, callback_data: postCb(n, "now.c") },
        ],
        [
          { text: `✏️ ${ctx.t("posts-btn-edit")}`, callback_data: postCb(n, "edit") },
          { text: `✖️ ${ctx.t("posts-btn-cancel")}`, callback_data: postCb(n, "cx") },
        ],
        [settingsButton(ctx.t, n)],
      );
      break;
    case "published": {
      const row: InlineKeyboardButton[] = [
        { text: `✏️ ${ctx.t("posts-btn-edit")}`, callback_data: postCb(n, "edit") },
      ];
      const first = post.messageIds[0];
      const link = channel && first !== undefined ? messageLink(channel, first) : null;
      if (link) row.push({ text: ctx.t("posts-btn-open"), url: link });
      rows.push(lifecycleButtons(ctx.t, n, post.options, "card"), row, [settingsButton(ctx.t, n)]);
      break;
    }
    case "unknown":
      rows.push([
        { text: ctx.t("posts-btn-mark-published"), callback_data: postCb(n, "ok") },
        { text: ctx.t("posts-btn-publish-again"), callback_data: postCb(n, "re") },
      ]);
      break;
    case "publishing":
    case "deleted":
      break;
  }
  rows.push(
    channel ? backRow(ctx.t, encodeCallbackData("sc", channel.number, "0")) : mainMenuRow(ctx.t),
  );
  return { inline_keyboard: rows };
}

function viewOfCard(card: PostCard): PostView | null {
  if (!card.note || !card.post.noteId) return null;
  return postViewOf(
    { ...card.post, noteId: card.post.noteId },
    card.note.content,
    card.channel?.botId ?? "",
  );
}

async function contributionLines(
  deps: Pick<PostHandlerDeps, "publishHooks">,
  view: PostView | null,
  tenant: TenantContext,
  t: ContributionTranslate,
): Promise<string[]> {
  if (!view || !deps.publishHooks) return [];
  const lines: string[] = [];
  for (const contribution of deps.publishHooks.menuContributions()) {
    lines.push(...((await contribution.cardLines?.(view, tenant, t)) ?? []));
  }
  return lines;
}

async function contributionRows(
  deps: Pick<PostHandlerDeps, "publishHooks">,
  view: PostView | null,
  tenant: TenantContext,
  t: ContributionTranslate,
): Promise<InlineKeyboardButton[][]> {
  if (!view || !deps.publishHooks) return [];
  const rows: InlineKeyboardButton[][] = [];
  for (const contribution of deps.publishHooks.menuContributions()) {
    for (const row of await contribution.buttons(view, tenant, t)) rows.push([...row]);
  }
  return rows;
}

/** Shows the card of post `number` in the pressed message (or a new one). */
export async function renderPostCard(
  ctx: BotConversationContext,
  deps: Pick<PostHandlerDeps, "queries" | "hooks" | "publishHooks">,
  tenant: TenantContext,
  number: number,
): Promise<void> {
  const card = await deps.queries.getCard(tenant, number);
  if (!card) {
    await showMenu(ctx, ctx.t("posts-error-not-found"), {
      inline_keyboard: [mainMenuRow(ctx.t)],
    });
    return;
  }
  const extra = deps.hooks
    ? await deps.hooks.current.cardLines({
        tenantId: tenant.tenantId,
        postId: card.post.id,
        locale: ctx.locale,
      })
    : [];
  const menuRows = deps.hooks
    ? await deps.hooks.current.menuRows({
        tenantId: tenant.tenantId,
        postId: card.post.id,
        postNumber: card.post.number,
        status: card.post.status,
        locale: ctx.locale,
      })
    : [];
  const view = viewOfCard(card);
  const translate: ContributionTranslate = (key, params) => ctx.t(key, params);
  const contributionText = await contributionLines(deps, view, tenant, translate);
  const contributionButtons = await contributionRows(deps, view, tenant, translate);
  const text = [cardText(ctx, card), ...extra, ...contributionText].join("\n");
  const keyboard = cardKeyboard(ctx, card);
  await showMenu(ctx, text, {
    inline_keyboard: [...keyboard.inline_keyboard, ...menuRows, ...contributionButtons],
  });
}

/** `/post<N>`, the post card, cancel, `/newpost` and `/newdraft`. */
export function registerPostCard(composer: Composer<BotContext>, deps: PostHandlerDeps): void {
  const renderCard = (ctx: BotContext, tenant: TenantContext, number: number) =>
    renderPostCard(ctx, deps, tenant, number);

  const privateChats = composer.chatType("private");
  privateChats.hears(POST_COMMAND, async (ctx) => {
    if (!ctx.tenant) return;
    await renderCard(ctx, ctx.tenant, Number(ctx.match[1]));
  });
  privateChats.command("newpost", async (ctx) => {
    if (!ctx.tenant) return;
    await ctx.reply(ctx.t("posts-newpost-prompt"), {
      reply_markup: { inline_keyboard: [mainMenuRow(ctx.t)] },
    });
  });
  privateChats.command("newdraft", async (ctx) => {
    if (!ctx.tenant) return;
    await deps.flow.setNoteMode(ctx.tenant);
    await ctx.reply(ctx.t("posts-newdraft-prompt"), {
      reply_markup: { inline_keyboard: [cancelRow(ctx.t, postCb(0, "ncx"))] },
    });
  });

  composer.callbackQuery(POST_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) return next();
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    if (number === 0) {
      if (arg === "new") {
        await ctx.answerCallbackQuery();
        await ctx.reply(ctx.t("posts-newpost-prompt"), {
          reply_markup: { inline_keyboard: [mainMenuRow(ctx.t)] },
        });
        return;
      }
      if (arg === "ncx") {
        await deps.flow.clear(tenant.botId, tenant.actorTelegramId);
        ctx.log.debug({ screen: "newdraft-prompt", origin: "main-menu" }, "posts dialog cancelled");
        await ctx.answerCallbackQuery({ text: ctx.t("common-cancelled") });
        if (deps.openMainMenu) {
          await deps.openMainMenu(ctx);
        } else {
          await showMenu(ctx, ctx.t("common-cancelled"), {
            inline_keyboard: [mainMenuRow(ctx.t)],
          });
        }
        return;
      }
      return next();
    }
    switch (arg) {
      case "card":
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, number);
        return;
      case "ecx": {
        await deps.flow.clear(tenant.botId, tenant.actorTelegramId);
        ctx.log.debug(
          { screen: "edit-prompt", origin: `post:${number}` },
          "posts dialog cancelled",
        );
        await ctx.answerCallbackQuery();
        await renderCard(ctx, tenant, number);
        return;
      }
      case "cx":
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t("posts-confirm-cancel", { number }), {
          inline_keyboard: [
            [
              { text: ctx.t("common-btn-yes"), callback_data: postCb(number, "cxok") },
              { text: ctx.t("common-btn-no"), callback_data: postCb(number, "card") },
            ],
          ],
        });
        return;
      case "cxok": {
        const card = await deps.queries.getCard(tenant, number);
        if (!card) {
          await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
          return;
        }
        const result = await deps.schedule.cancel(tenant, card.post.id);
        if (!result.ok) {
          await alertError(ctx, result.error);
          return;
        }
        await ctx.answerCallbackQuery({ text: ctx.t("posts-cancelled", { number }) });
        await renderCard(ctx, tenant, number);
        return;
      }
      default:
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
    }
  });
}
