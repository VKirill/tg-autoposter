import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { EditablePost, PostsApi } from "../../posts/index.js";
import type { InteractionService } from "../services/interaction-service.js";
import { HIDDEN_CONVERSATION } from "./conversations/hidden-input.js";
import { QUIZ_CONVERSATION } from "./conversations/quiz-input.js";
import type { InteractionConversationArg } from "./conversations/shared.js";

const HIDDEN_CALLBACK = /^ht\|(\d+)\|(m|set|del)$/;
const QUIZ_CALLBACK = /^qs\|(\d+)\|(m|set|del)$/;
const EDITABLE = new Set(["draft", "scheduled"]);

export interface InteractionSetupDeps {
  readonly posts: Pick<PostsApi, "getPostForEdit" | "refreshPreview">;
  readonly interactions: InteractionService;
  readonly logger: Logger;
}

function paramsOf(error: { params: Readonly<Record<string, string | number | boolean>> }) {
  return Object.fromEntries(
    Object.entries(error.params).map(([key, value]) => [
      key,
      typeof value === "boolean" ? String(value) : value,
    ]),
  );
}

/** Edits the setup card in place; without a message sends a new one. */
async function showMenu(
  ctx: BotContext,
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

/** Hidden-text and quiz setup reached from the rows under a draft preview. */
export function registerInteractionSetup(
  composer: Composer<BotContext>,
  deps: InteractionSetupDeps,
): void {
  const log = deps.logger.child({ component: "interaction-setup" });

  async function load(
    ctx: BotContext,
    postNumber: number,
  ): Promise<{ tenant: TenantContext; post: EditablePost } | null> {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return null;
    }
    const result = await deps.posts.getPostForEdit(tenant, postNumber);
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: ctx.t(result.error.messageKey, paramsOf(result.error)),
        show_alert: true,
      });
      return null;
    }
    return { tenant, post: result.value };
  }

  function conversationArg(
    ctx: BotContext,
    tenant: TenantContext,
    post: EditablePost,
  ): InteractionConversationArg {
    return {
      postId: post.postId,
      postNumber: post.postNumber,
      locale: ctx.locale,
      tenantId: tenant.tenantId,
      botId: tenant.botId,
      actorTelegramId: tenant.actorTelegramId,
      role: tenant.role,
    };
  }

  function keyboard(
    ctx: BotContext,
    prefix: "ht" | "qs",
    postNumber: number,
    exists: boolean,
    editable: boolean,
  ): InlineKeyboardMarkup {
    const rows: InlineKeyboardButton[][] = [];
    if (editable) {
      rows.push([
        {
          text: ctx.t(exists ? "templates-change" : "templates-set"),
          callback_data: encodeCallbackData(prefix, postNumber, "set"),
        },
      ]);
      if (exists) {
        rows.push([
          {
            text: ctx.t("templates-remove"),
            callback_data: encodeCallbackData(prefix, postNumber, "del"),
          },
        ]);
      }
    }
    rows.push([
      {
        text: ctx.t("common-btn-back"),
        callback_data: encodeCallbackData("p", postNumber, "menu"),
      },
    ]);
    return { inline_keyboard: rows };
  }

  async function hiddenText(ctx: BotContext, tenantId: string, postId: string): Promise<string> {
    const stats = await deps.interactions.stats(tenantId, postId);
    const lines = [ctx.t("templates-hidden-menu")];
    if (stats.hidden) {
      lines.push(
        ctx.t("templates-card-hidden", { clicks: stats.hidden.clicks, users: stats.hidden.users }),
      );
    }
    return lines.join("\n");
  }

  async function quizText(ctx: BotContext, tenantId: string, postId: string): Promise<string> {
    const [stats, setup] = await Promise.all([
      deps.interactions.stats(tenantId, postId),
      deps.interactions.getSetup(tenantId, postId),
    ]);
    const lines = [ctx.t("templates-quiz-menu")];
    if (stats.quiz) {
      const correctPercent =
        stats.quiz.total === 0 ? 0 : Math.round((stats.quiz.correct / stats.quiz.total) * 100);
      lines.push(ctx.t("templates-card-quiz", { total: stats.quiz.total, correctPercent }));
      setup.quiz?.options.forEach((option, index) => {
        lines.push(
          ctx.t("templates-card-quiz-option", {
            index: index + 1,
            option,
            count: stats.quiz?.perOption[index] ?? 0,
          }),
        );
      });
    }
    return lines.join("\n");
  }

  async function render(
    ctx: BotContext,
    prefix: "ht" | "qs",
    tenant: TenantContext,
    post: EditablePost,
  ): Promise<void> {
    const setup = await deps.interactions.getSetup(tenant.tenantId, post.postId);
    const exists = prefix === "ht" ? setup.hidden !== null : setup.quiz !== null;
    const text =
      prefix === "ht"
        ? await hiddenText(ctx, tenant.tenantId, post.postId)
        : await quizText(ctx, tenant.tenantId, post.postId);
    await showMenu(
      ctx,
      text,
      keyboard(ctx, prefix, post.postNumber, exists, EDITABLE.has(post.status)),
    );
  }

  async function handle(
    ctx: BotContext,
    prefix: "ht" | "qs",
    postNumber: number,
    action: string,
  ): Promise<void> {
    const loaded = await load(ctx, postNumber);
    if (!loaded) return;
    const { tenant, post } = loaded;
    log.debug(
      { tenantId: tenant.tenantId, postId: post.postId, prefix, action },
      "interaction setup action",
    );

    if (action === "m") {
      await ctx.answerCallbackQuery();
      await render(ctx, prefix, tenant, post);
      return;
    }
    if (!EDITABLE.has(post.status)) {
      await ctx.answerCallbackQuery({
        text: ctx.t("posts-error-wrong-status", { status: post.status }),
        show_alert: true,
      });
      return;
    }
    if (action === "set") {
      await ctx.answerCallbackQuery();
      await ctx.conversation.enter(
        prefix === "ht" ? HIDDEN_CONVERSATION : QUIZ_CONVERSATION,
        conversationArg(ctx, tenant, post),
      );
      return;
    }

    if (prefix === "ht") await deps.interactions.removeHidden(tenant.tenantId, post.postId);
    else await deps.interactions.removeQuiz(tenant.tenantId, post.postId);
    await ctx.answerCallbackQuery({ text: ctx.t("templates-saved") });
    await deps.posts.refreshPreview(tenant, post.postId);
  }

  composer.callbackQuery(HIDDEN_CALLBACK, async (ctx) => {
    const [, number, action] = ctx.match as RegExpMatchArray;
    await handle(ctx, "ht", Number(number), action ?? "m");
  });

  composer.callbackQuery(QUIZ_CALLBACK, async (ctx) => {
    const [, number, action] = ctx.match as RegExpMatchArray;
    await handle(ctx, "qs", Number(number), action ?? "m");
  });
}
