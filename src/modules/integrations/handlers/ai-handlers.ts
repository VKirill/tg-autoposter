import { GrammyError, type Composer } from "grammy";
import type { InlineKeyboardButton, InlineKeyboardMarkup } from "grammy/types";

import {
  describeTelegramError,
  MAIN_MENU_CALLBACK,
  type BotContext,
} from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostMenuContribution, PostsApi } from "../../posts/index.js";
import type { AiAssistantService } from "../services/ai-assistant-service.js";
import {
  AI_GENERATE_CONVERSATION,
  type AiGenerateConversationArg,
} from "./ai-generate-conversation.js";

export const AI_CALLBACK = /^ai\|(\d+)\|(.+)$/;
export const AI_MENU_CONTRIBUTION_ID = "integrations-ai";
const LENGTHS = [1000, 700, 400] as const;

export interface AiHandlerDeps {
  readonly assistant: AiAssistantService;
  readonly posts: Pick<PostsApi, "getPostForEdit" | "refreshPreview">;
  readonly channels: Pick<
    ChannelsApi,
    "listChannelsWithPermission" | "getChannelByNumber" | "requirePermission"
  >;
}

export function aiCb(shortId: number, arg: string): string {
  return encodeCallbackData("ai", shortId, arg);
}

function editableStatus(status: string): boolean {
  return !["published", "publishing", "deleted"].includes(status);
}

/** Draft-menu rows for the two AI edit actions. Empty rows hide the feature completely. */
export function createAiPostMenuContribution(
  assistant: Pick<AiAssistantService, "isEnabled">,
): PostMenuContribution {
  return {
    id: AI_MENU_CONTRIBUTION_ID,
    order: 400,
    async buttons(view, _actor, t) {
      if (!assistant.isEnabled() || !editableStatus(view.status)) return [];
      return [
        [
          { text: t("integrations-ai-shorten"), callback_data: aiCb(view.number, "s") },
          { text: t("integrations-ai-headlines"), callback_data: aiCb(view.number, "h") },
        ],
      ];
    },
  };
}

async function editOrReply(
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

function alertText(ctx: BotContext, error: DomainError): string {
  return ctx.t(error.messageKey, error.params as never);
}

async function alertError(ctx: BotContext, error: DomainError): Promise<void> {
  await ctx.answerCallbackQuery({ text: alertText(ctx, error), show_alert: true });
}

async function renderLengthChoice(ctx: BotContext, postNumber: number): Promise<void> {
  const rows: InlineKeyboardButton[][] = [
    LENGTHS.map((length) => ({
      text: `${length}`,
      callback_data: aiCb(postNumber, `sl.${length}`),
    })),
    [
      {
        text: ctx.t("common-btn-back"),
        callback_data: encodeCallbackData("p", postNumber, "menu"),
      },
    ],
  ];
  await editOrReply(ctx, ctx.t("integrations-ai-shorten-length"), { inline_keyboard: rows });
}

async function renderChannelChoice(ctx: BotContext, deps: AiHandlerDeps, tenant: TenantContext) {
  const channels = await deps.channels.listChannelsWithPermission(tenant, "create");
  const rows: InlineKeyboardButton[][] = channels.map((channel) => [
    { text: channel.title, callback_data: aiCb(channel.number, "gc") },
  ]);
  rows.push([{ text: ctx.t("common-btn-back"), callback_data: MAIN_MENU_CALLBACK }]);
  await editOrReply(ctx, ctx.t("integrations-ai-choose-channel"), { inline_keyboard: rows });
}

async function refreshAfterApply(
  ctx: BotContext,
  deps: AiHandlerDeps,
  tenant: TenantContext,
  postId: string,
  postNumber: number,
): Promise<void> {
  await ctx.answerCallbackQuery({
    text: ctx.t("integrations-ai-applied", { number: postNumber }),
  });
  try {
    await deps.posts.refreshPreview(tenant, postId);
  } catch (error) {
    ctx.log.warn(
      { telegram: describeTelegramError(error), postId },
      "ai applied preview refresh failed",
    );
  }
}

/** `ai|<n>|<arg>` callbacks: draft actions, proposal decisions and generation entry. */
export function registerAiHandlers(composer: Composer<BotContext>, deps: AiHandlerDeps): void {
  composer.callbackQuery(AI_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    if (!deps.assistant.isEnabled()) {
      await ctx.answerCallbackQuery({ text: ctx.t("integrations-ai-disabled"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const arg = ctx.match[2] ?? "";

    if (arg === "g" && number === 0) {
      if ((await deps.channels.listChannelsWithPermission(tenant, "create")).length === 0) {
        await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
        return;
      }
      await ctx.answerCallbackQuery();
      await renderChannelChoice(ctx, deps, tenant);
      return;
    }

    if (arg === "gc") {
      const channel = await deps.channels.getChannelByNumber(tenant, number);
      if (!channel) {
        await ctx.answerCallbackQuery({
          text: ctx.t("channels-error-not-found"),
          show_alert: true,
        });
        return;
      }
      const allowed = await deps.channels.requirePermission(tenant, channel.id, "create");
      if (!allowed.ok) {
        await alertError(ctx, allowed.error);
        return;
      }
      await ctx.answerCallbackQuery();
      const conversationArg: AiGenerateConversationArg = {
        channelId: channel.id,
        channelNo: channel.number,
        locale: ctx.locale,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      await ctx.conversation.enter(AI_GENERATE_CONVERSATION, conversationArg);
      return;
    }

    const post = await deps.posts.getPostForEdit(tenant, number);
    if (!post.ok) {
      await alertError(ctx, post.error);
      return;
    }

    if (arg === "s") {
      await ctx.answerCallbackQuery();
      await renderLengthChoice(ctx, number);
      return;
    }

    const length = /^sl\.(\d+)$/.exec(arg)?.[1];
    if (length !== undefined) {
      const targetLength = Number(length);
      if (!LENGTHS.includes(targetLength as (typeof LENGTHS)[number])) {
        await ctx.answerCallbackQuery();
        return;
      }
      const result = await deps.assistant.requestShorten(tenant, number, targetLength, "menu");
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      return;
    }

    if (arg === "h") {
      const result = await deps.assistant.requestHeadlines(tenant, number);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      return;
    }

    if (arg === "ok") {
      const result = await deps.assistant.accept(tenant, number);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await refreshAfterApply(ctx, deps, tenant, result.value.postId, number);
      return;
    }

    const pick = /^hp\.(\d+)$/.exec(arg)?.[1];
    if (pick !== undefined) {
      const result = await deps.assistant.pickHeadline(tenant, number, Number(pick));
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await refreshAfterApply(ctx, deps, tenant, result.value.postId, number);
      return;
    }

    if (arg === "re") {
      const result = await deps.assistant.retry(tenant, number);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      return;
    }

    if (arg === "no") {
      const result = await deps.assistant.discard(tenant, number);
      if (!result.ok) {
        await alertError(ctx, result.error);
        return;
      }
      await ctx.answerCallbackQuery();
      try {
        await deps.posts.refreshPreview(tenant, post.value.postId);
      } catch (error) {
        ctx.log.warn(
          { telegram: describeTelegramError(error), postId: post.value.postId },
          "ai discard preview refresh failed",
        );
      }
    }
  });
}
