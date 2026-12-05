import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import {
  cancelRow,
  mainMenuRow,
  type BotContext,
  type BotConversationContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelView } from "../../channels/index.js";
import { validate } from "../models/post-content.js";
import type { PostOptions } from "../models/post-options.js";
import type { LoadedPost } from "../services/draft-service.js";
import { errorParams, postErrors } from "../services/post-errors.js";
import type { Translate } from "../services/preview-service.js";
import type { PostHandlerDeps } from "./composer.js";
import { lifecycleButtons } from "./lifecycle-labels.js";
import {
  postViewOf,
  type PostView,
  type Translate as ContributionTranslate,
} from "../services/publish-hooks.js";

export const POST_CALLBACK = /^p\|(\d+)\|(.+)$/;

export function postCb(postNumber: number, arg: string): string {
  return encodeCallbackData("p", postNumber, arg);
}

/** The inline menu under a draft preview. */
export function buildDraftKeyboard(
  t: Translate,
  post: { number: number; options: PostOptions },
  channel: ChannelView | null,
  origin: "menu" | "card" = "menu",
): InlineKeyboardMarkup {
  const n = post.number;
  return {
    inline_keyboard: [
      [
        {
          text: `📢 ${channel?.title ?? t("posts-btn-choose-channel")}`,
          callback_data: postCb(n, "ch"),
        },
      ],
      lifecycleButtons(t, n, post.options, origin),
      [
        { text: `🚀 ${t("posts-btn-publish-now")}`, callback_data: postCb(n, "now") },
        { text: `🗓 ${t("posts-btn-schedule")}`, callback_data: postCb(n, "sch") },
      ],
      [{ text: `⏭ ${t("posts-btn-next-slot")}`, callback_data: postCb(n, "slot") }],
      [
        { text: `✏️ ${t("posts-btn-edit")}`, callback_data: postCb(n, "edit") },
        { text: `🗑 ${t("posts-btn-delete")}`, callback_data: postCb(n, "del") },
      ],
      [settingsButton(t, n)],
    ],
  };
}

/** "⚙️ Settings" row: pin, unpin, delete and send options (`po|<n>|menu`). */
export function settingsButton(t: Translate, postNumber: number): InlineKeyboardButton {
  return {
    text: `⚙️ ${t("posts-btn-settings")}`,
    callback_data: encodeCallbackData("po", postNumber, "menu"),
  };
}

/** Edits the menu message in place; without a message sends a new one. */
export async function showMenu(
  ctx: BotConversationContext,
  text: string,
  reply_markup: InlineKeyboardMarkup,
): Promise<void> {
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

export async function alertError(ctx: BotConversationContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t(
      error.messageKey,
      errorParams(error, (key) => ctx.t(key)),
    ),
    show_alert: true,
  });
}

function viewOfLoaded(loaded: LoadedPost): PostView | null {
  if (!loaded.note || !loaded.post.noteId) return null;
  return postViewOf(
    { ...loaded.post, noteId: loaded.post.noteId },
    loaded.note.content,
    loaded.channel?.botId ?? "",
  );
}

async function contributionRows(
  deps: PostHandlerDeps,
  view: PostView | null,
  tenant: TenantContext | undefined,
  t: ContributionTranslate,
): Promise<InlineKeyboardButton[][]> {
  if (!view || !tenant || !deps.publishHooks) return [];
  const rows: InlineKeyboardButton[][] = [];
  for (const contribution of deps.publishHooks.menuContributions()) {
    for (const row of await contribution.buttons(view, tenant, t)) rows.push([...row]);
  }
  return rows;
}

/** Re-renders the draft menu text and keyboard in the pressed message. */
export async function renderDraftMenu(
  ctx: BotConversationContext,
  deps: PostHandlerDeps,
  loaded: LoadedPost,
): Promise<void> {
  const issues = loaded.note
    ? validate(loaded.note.content, { longFormat: loaded.post.options.longFormat ?? "none" })
    : [];
  const text = deps.preview.menuText(ctx.t, {
    post: loaded.post,
    channel: loaded.channel,
    issues,
  });
  const rowInput = {
    tenantId: loaded.post.tenantId,
    postId: loaded.post.id,
    postNumber: loaded.post.number,
    status: loaded.post.status,
    locale: ctx.locale,
    longFormat: loaded.post.options.longFormat ?? "none",
  };
  const [extraRows, issueRows] = deps.hooks
    ? await Promise.all([
        deps.hooks.current.menuRows(rowInput),
        deps.hooks.current.issueActions({ ...rowInput, issues }),
      ])
    : [[], []];
  const keyboard = buildDraftKeyboard(ctx.t, loaded.post, loaded.channel);
  const contributions = await contributionRows(
    deps,
    viewOfLoaded(loaded),
    ctx.tenant,
    (key, params) => ctx.t(key, params),
  );
  await showMenu(ctx, text, {
    inline_keyboard: [...keyboard.inline_keyboard, ...issueRows, ...extraRows, ...contributions],
  });
}

/** The list of channels the user may post to; picks go to `p|<n>|chs.<channelNo>`. */
export async function renderChannelChoice(
  ctx: BotConversationContext,
  deps: PostHandlerDeps,
  tenant: TenantContext,
  loaded: LoadedPost,
): Promise<void> {
  const n = loaded.post.number;
  const targets = await deps.channels.listChannelsWithPermission(tenant, "create");
  const rows: InlineKeyboardButton[][] = targets.map((channel) => [
    {
      text: `${channel.id === loaded.post.channelId ? "• " : ""}${channel.title}`,
      callback_data: postCb(n, `chs.${channel.number}`),
    },
  ]);
  rows.push([{ text: ctx.t("common-btn-back"), callback_data: postCb(n, "menu") }]);
  await showMenu(ctx, ctx.t("posts-choose-channel"), { inline_keyboard: rows });
}

/** Handles `p|<n>|<arg>` for the draft menu; unknown args go to later handlers. */
export function registerPostMenu(composer: Composer<BotContext>, deps: PostHandlerDeps): void {
  const { drafts } = deps;

  composer.callbackQuery(POST_CALLBACK, async (ctx, next) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";
    if (number === 0) return next();
    const loaded = await drafts.loadPostByNumber(tenant, number);
    if (!loaded) {
      await ctx.answerCallbackQuery({ text: ctx.t("posts-error-not-found"), show_alert: true });
      return;
    }

    switch (arg) {
      case "menu":
        await ctx.answerCallbackQuery();
        await renderDraftMenu(ctx, deps, loaded);
        return;
      case "ch":
        await ctx.answerCallbackQuery();
        await renderChannelChoice(ctx, deps, tenant, loaded);
        return;
      case "edit": {
        if (!(await drafts.canEdit(tenant, loaded.post))) {
          await alertError(ctx, postErrors.forbidden());
          return;
        }
        await deps.flow.setEditMode(tenant, loaded.post.id);
        await ctx.answerCallbackQuery();
        await ctx.reply(ctx.t("posts-edit-prompt", { number }), {
          reply_markup: { inline_keyboard: [cancelRow(ctx.t, postCb(number, "ecx"))] },
        });
        return;
      }
      case "del":
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t("posts-confirm-delete", { number }), {
          inline_keyboard: [
            [
              { text: ctx.t("common-btn-yes"), callback_data: postCb(number, "delok") },
              { text: ctx.t("common-btn-no"), callback_data: postCb(number, "menu") },
            ],
          ],
        });
        return;
      case "delok": {
        const result = await drafts.deleteDraft(tenant, loaded.post.id);
        if (!result.ok) {
          await alertError(ctx, result.error);
          return;
        }
        await ctx.answerCallbackQuery({ text: ctx.t("posts-deleted") });
        await showMenu(ctx, ctx.t("posts-deleted"), {
          inline_keyboard: [mainMenuRow(ctx.t)],
        });
        return;
      }
      case "ok":
      case "re": {
        const result =
          arg === "ok"
            ? await deps.schedule.markPublished(tenant, loaded.post.id)
            : await deps.schedule.publishNow(tenant, loaded.post.id);
        if (!result.ok) {
          await alertError(ctx, result.error);
          return;
        }
        await ctx.answerCallbackQuery();
        await showMenu(ctx, ctx.t(arg === "ok" ? "common-done" : "posts-publishing"), {
          inline_keyboard: [
            [
              {
                text: ctx.t("posts-lifecycle-open-post"),
                callback_data: postCb(number, "card"),
              },
            ],
          ],
        });
        return;
      }
      default:
        await next();
    }
  });
}
