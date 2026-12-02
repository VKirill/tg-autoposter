import type { Queue } from "bullmq";
import { Composer } from "grammy";

import type { Logger } from "../../../infrastructure/logger/index.js";
import type { RateLimitChatType } from "../../../infrastructure/queue/index.js";
import type { BotContext } from "../../../infrastructure/telegram/index.js";
import { parseCallbackData } from "../../../shared/index.js";
import type { PostLookup, PostsApi } from "../../posts/index.js";
import { enqueueReactionsRefresh } from "../jobs/reactions-refresh-job.js";
import { truncateAlert } from "../models/interactions.js";
import type { InteractionService } from "../services/interaction-service.js";

export interface PublicCallbacksDeps {
  readonly posts: Pick<PostsApi, "findPostByNumber">;
  readonly interactions: InteractionService;
  readonly postLifecycleQueue: Pick<Queue, "add">;
  readonly logger: Logger;
}

type RejectReason = "post_missing" | "chat_mismatch" | "index_out_of_range";

function positiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function chatTypeOf(type: string): RateLimitChatType {
  if (type === "private") return "private";
  if (type === "group") return "group";
  return type === "channel" ? "channel" : "supergroup";
}

/**
 * Buttons under published channel posts. These users are subscribers, not
 * tenant members, so this composer is installed before the tenant access gate.
 */
export function createPublicCallbacksComposer(deps: PublicCallbacksDeps): Composer<BotContext> {
  const log = deps.logger.child({ component: "public-callbacks" });
  const composer = new Composer<BotContext>();

  async function reject(
    ctx: BotContext,
    reason: RejectReason,
    postNumber: number | null,
  ): Promise<void> {
    ctx.log.warn({ reason, postNumber }, "public callback rejected");
    await ctx.answerCallbackQuery({ text: ctx.t("templates-button-expired") });
  }

  /**
   * The click must belong to the first message of the published post and to
   * the keyboard stored at publish time; old or cross-chat buttons die here.
   */
  async function guard(ctx: BotContext, postNo: number | null): Promise<PostLookup | null> {
    if (postNo === null) {
      await reject(ctx, "post_missing", null);
      return null;
    }
    const tenantId = ctx.botRecord.tenantId;
    const post = await deps.posts.findPostByNumber(tenantId, postNo);
    const message = ctx.callbackQuery?.message;
    const [messageId] = post?.messageIds ?? [];
    if (!post || post.status !== "published" || !message) {
      await reject(ctx, "post_missing", postNo);
      return null;
    }
    const keyboardMatches =
      message.message_id === messageId &&
      (await deps.interactions.keyboardMatches(
        tenantId,
        post.id,
        message.chat.id,
        message.message_id,
      ));
    if (!keyboardMatches) {
      await reject(ctx, "chat_mismatch", postNo);
      return null;
    }
    return post;
  }

  async function reaction(ctx: BotContext, postNo: number | null, index: number): Promise<void> {
    const post = await guard(ctx, postNo);
    if (!post || postNo === null || !ctx.from) return;
    const tenantId = ctx.botRecord.tenantId;
    const vote = await deps.interactions.vote(tenantId, post.id, ctx.from.id, index);
    if (!vote.ok) {
      if (vote.error === "not_ready") {
        await ctx.answerCallbackQuery({ text: ctx.t("templates-reaction-not-ready") });
        return;
      }
      await reject(ctx, "index_out_of_range", postNo);
      return;
    }
    ctx.log.debug({ postId: post.id, index, active: vote.value.active }, "reaction vote");
    const message = ctx.callbackQuery?.message;
    if (message) {
      await enqueueReactionsRefresh(deps.postLifecycleQueue, {
        postId: post.id,
        tenantId,
        botId: ctx.botRecord.id,
        postNumber: postNo,
        chatType: chatTypeOf(message.chat.type),
      });
    }
    await ctx.answerCallbackQuery({
      text: vote.value.active
        ? ctx.t("templates-reaction-set", { emoji: vote.value.emoji })
        : ctx.t("templates-reaction-removed"),
    });
  }

  async function hidden(ctx: BotContext, postNo: number | null): Promise<void> {
    const post = await guard(ctx, postNo);
    if (!post || postNo === null || !ctx.from) return;
    const revealed = await deps.interactions.reveal(ctx.botRecord.tenantId, post.id, ctx.from.id);
    if (!revealed.ok) {
      await ctx.answerCallbackQuery({ text: ctx.t("templates-hidden-missing"), show_alert: true });
      return;
    }
    ctx.log.debug({ postId: post.id, short: revealed.value.short }, "hidden reveal");
    if (revealed.value.short) {
      await ctx.answerCallbackQuery({ text: truncateAlert(revealed.value.text), show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({
      url: `https://t.me/${ctx.me.username}?start=h_${postNo}`,
    });
  }

  async function quiz(ctx: BotContext, postNo: number | null, index: number): Promise<void> {
    const post = await guard(ctx, postNo);
    if (!post || postNo === null || !ctx.from) return;
    const answer = await deps.interactions.answer(
      ctx.botRecord.tenantId,
      post.id,
      ctx.from.id,
      index,
    );
    if (!answer.ok) {
      if (answer.error === "expired") {
        await reject(ctx, "index_out_of_range", postNo);
        return;
      }
      await ctx.answerCallbackQuery({ text: ctx.t("templates-button-expired") });
      return;
    }
    const value = answer.value;
    ctx.log.debug({ postId: post.id, first: value.first, correct: value.correct }, "quiz answer");
    let text: string;
    if (!value.first) {
      text = ctx.t("templates-quiz-already", {
        answer: value.chosenText,
        result: ctx.t(
          value.correct ? "templates-quiz-result-correct" : "templates-quiz-result-wrong",
        ),
      });
    } else if (value.correct) {
      text = ctx.t("templates-quiz-correct", { explanation: value.explanation ?? "" });
    } else {
      text = ctx.t("templates-quiz-wrong", {
        answer: value.correctText,
        explanation: value.explanation ?? "",
      });
    }
    await ctx.answerCallbackQuery({ text: truncateAlert(text), show_alert: true });
  }

  composer.on("callback_query:data", async (ctx, next) => {
    const parsed = parseCallbackData(ctx.callbackQuery.data);
    if (!parsed || !["rx", "hd", "qz", "pv"].includes(parsed.prefix)) return next();
    const postNo = positiveInt(parsed.shortId);
    const index = positiveInt(parsed.arg) ?? (parsed.arg === "0" ? 0 : -1);

    if (parsed.prefix === "pv" && parsed.arg === "p") {
      await ctx.answerCallbackQuery({ text: ctx.t("templates-preview-button") });
      return;
    }
    if (parsed.prefix === "rx" && index >= 0) return reaction(ctx, postNo, index);
    if (parsed.prefix === "hd" && parsed.arg === "r") return hidden(ctx, postNo);
    if (parsed.prefix === "qz" && index >= 0) return quiz(ctx, postNo, index);
    await reject(ctx, "post_missing", postNo);
  });

  // A long hidden text opens in the bot's private chat through this deep link.
  composer.chatType("private").command("start", async (ctx, next) => {
    const match = /^h_(\d+)$/.exec(ctx.match.trim());
    if (!match) return next();
    const postNo = positiveInt(match[1] ?? "");
    const tenantId = ctx.botRecord.tenantId;
    const post = postNo === null ? null : await deps.posts.findPostByNumber(tenantId, postNo);
    if (!post || post.status !== "published") {
      log.debug({ tenantId, postNumber: postNo }, "hidden deep link rejected: no published post");
      await ctx.reply(ctx.t("templates-hidden-missing"));
      return;
    }
    const revealed = await deps.interactions.reveal(tenantId, post.id, ctx.from.id);
    if (!revealed.ok) {
      await ctx.reply(ctx.t("templates-hidden-missing"));
      return;
    }
    ctx.log.debug({ postId: post.id, short: revealed.value.short }, "hidden reveal");
    await ctx.reply(revealed.value.text, {
      entities: revealed.value.entities.map((entity) => ({ ...entity })) as never,
    });
  });

  return composer;
}
