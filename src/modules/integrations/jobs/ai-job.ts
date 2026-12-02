import type { Job } from "bullmq";
import type { InlineKeyboardMarkup } from "grammy/types";
import type { Redis } from "ioredis";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import { LlmError, type LlmClient, type LlmResult } from "../../../infrastructure/llm/index.js";
import { childLogger, type Logger } from "../../../infrastructure/logger/index.js";
import type { JobRegistration } from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type TenantContext } from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import {
  parseLimitedHtml,
  toLimitedHtml,
  type PostContentJson,
  type PostsApi,
  type SystemPostView,
} from "../../posts/index.js";
import { buildGeneratePrompt, buildHeadlinesPrompt, parseHeadlines } from "../models/ai-prompts.js";
import {
  AI_JOB,
  AI_PROPOSAL_TTL_SECONDS,
  aiBriefKey,
  aiProposalKey,
  type AiAssistantService,
  type AiJobData,
  type AiProposal,
  type ShortenTextError,
} from "../services/ai-assistant-service.js";
import type { LlmQuota } from "../services/llm-quota.js";

export interface AiJobDeps {
  readonly assistant: AiAssistantService;
  readonly llmClient: LlmClient | undefined;
  readonly quota: LlmQuota;
  readonly redis: Redis;
  readonly posts: Pick<
    PostsApi,
    "getPostForSystem" | "listRecentPublishedTexts" | "createDraftFromContent" | "refreshPreview"
  >;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly i18n: I18n;
  readonly logger: Logger;
}

const EDITABLE = new Set(["draft", "scheduled", "failed", "cancelled", "unknown"]);
const PREVIEW_CHARS = 3200;

function tenantOf(data: AiJobData): TenantContext {
  // Permission was checked before enqueueing; the job applies that approved request.
  return {
    tenantId: data.tenantId,
    botId: data.botId,
    actorTelegramId: data.actorTelegramId,
    role: "owner",
  };
}

function truncate(text: string, limit = PREVIEW_CHARS): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function proposalKeyboard(
  locale: Locale,
  i18n: I18n,
  postNumber: number,
  proposal: AiProposal,
): InlineKeyboardMarkup {
  const cb = (arg: string) => encodeCallbackData("ai", postNumber, arg);
  if (proposal.op === "headlines") {
    return {
      inline_keyboard: [
        ...proposal.headlines.map((_, index) => [
          { text: `⭐ ${index + 1}`, callback_data: cb(`hp.${index}`) },
        ]),
        [
          { text: i18n.t(locale, "integrations-ai-retry"), callback_data: cb("re") },
          { text: i18n.t(locale, "integrations-ai-discard"), callback_data: cb("no") },
        ],
      ],
    };
  }
  return {
    inline_keyboard: [
      [
        { text: i18n.t(locale, "integrations-ai-accept"), callback_data: cb("ok") },
        { text: i18n.t(locale, "integrations-ai-retry"), callback_data: cb("re") },
      ],
      [{ text: i18n.t(locale, "integrations-ai-discard"), callback_data: cb("no") }],
    ],
  };
}

function proposalText(locale: Locale, i18n: I18n, proposal: AiProposal): string {
  if (proposal.op === "headlines") {
    const lines = proposal.headlines.map((headline, index) => `${index + 1}. ${headline}`);
    return truncate(`${i18n.t(locale, "integrations-ai-headlines-result")}\n\n${lines.join("\n")}`);
  }
  return truncate(
    `${i18n.t(locale, "integrations-ai-proposal", {
      length: proposal.content.text.length,
      remaining: proposal.remaining,
    })}\n\n${proposal.content.text}`,
  );
}

function errorKey(code: LlmError["code"]): string {
  if (code === "llm_rate_limited") return "integrations-ai-error-rate-limited";
  if (code === "llm_timeout") return "integrations-ai-error-timeout";
  return "integrations-ai-error-failed";
}

function shortenErrorKey(error: ShortenTextError): string {
  if (error === "quota_exceeded") return "integrations-ai-quota-exceeded";
  if (error === "too_long") return "integrations-ai-too-long";
  return errorKey(error);
}

function emptyContent(text: string, entities: PostContentJson["entities"]): PostContentJson {
  return {
    version: 1,
    text,
    entities,
    media: [],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [], mediaGroupId: null },
  };
}

type EditableSystemPost = SystemPostView & { readonly content: PostContentJson };

function postEditable(post: SystemPostView | null): post is EditableSystemPost {
  return post !== null && post.content !== null && EDITABLE.has(post.status);
}

/** `integrations/ai`: runs one queued LLM request and edits its status message. */
export function aiJob(deps: AiJobDeps): JobRegistration {
  const baseLog = deps.logger.child({ job: AI_JOB });

  async function editStatus(
    data: AiJobData,
    text: string,
    replyMarkup?: InlineKeyboardMarkup,
  ): Promise<void> {
    const handle = await deps.getBotApi(data.botId);
    if (!handle) return;
    try {
      await handle.api.editMessageText(data.statusChatId, data.statusMessageId, truncate(text), {
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    } catch (error) {
      baseLog.warn(
        {
          telegram: describeTelegramError(error),
          tenantId: data.tenantId,
          botId: data.botId,
          requestId: data.requestId,
        },
        "ai status edit failed",
      );
    }
  }

  async function refund(
    data: AiJobData,
    at: Date,
    log: ReturnType<typeof childLogger>,
  ): Promise<void> {
    try {
      await deps.quota.refund(data.tenantId, data.actorTelegramId, at);
    } catch (error) {
      log.warn({ err: error }, "ai quota refund failed");
    }
  }

  async function failWithKey(
    data: AiJobData,
    locale: Locale,
    key: string,
    params: Record<string, string | number> = {},
  ): Promise<void> {
    await editStatus(data, deps.i18n.t(locale, key, params));
  }

  async function process(job: Job<AiJobData>): Promise<Record<string, unknown>> {
    const data = job.data;
    const log = childLogger(baseLog, {
      tenantId: data.tenantId,
      botId: data.botId,
      requestId: data.requestId,
      op: data.op,
      postId: data.postId,
      channelId: data.channelId,
    });
    if (!deps.llmClient) return { skipped: "disabled" };
    const locale = await deps.directory.getUserLocale(data.actorTelegramId);
    const tenant = tenantOf(data);
    const consumedAt = new Date(job.timestamp);
    let usage: LlmResult | null;

    try {
      if (data.op === "shorten") {
        if (!data.postId || !data.targetLength) throw new Error("ai shorten input missing");
        const post = await deps.posts.getPostForSystem(data.postId);
        if (!postEditable(post)) {
          await refund(data, consumedAt, log);
          await failWithKey(data, locale, "integrations-ai-post-not-editable");
          return { skipped: "post_not_editable" };
        }
        const shortened = await deps.assistant.shortenText(
          {
            tenantId: data.tenantId,
            telegramUserId: data.actorTelegramId,
            text: post.content.text,
            entities: post.content.entities,
            maxLength: data.targetLength,
          },
          { quotaMode: "reserved", now: consumedAt, refundOnError: false },
        );
        if (!shortened.ok) {
          await refund(data, consumedAt, log);
          const key = shortenErrorKey(shortened.error);
          const params: Record<string, string | number> =
            shortened.error === "too_long" ? { limit: data.targetLength } : {};
          log.error(
            { code: shortened.error, err: { name: "AiError", code: shortened.error } },
            "ai request failed",
          );
          await failWithKey(data, locale, key, params);
          return { failed: shortened.error };
        }
        usage = shortened.value.usage;
        const proposal: AiProposal = {
          op: "shorten",
          targetLength: data.targetLength,
          content: { text: shortened.value.text, entities: shortened.value.entities },
          remaining: shortened.value.remaining,
        };
        await deps.redis.set(
          aiProposalKey(data.tenantId, post.id),
          JSON.stringify(proposal),
          "EX",
          AI_PROPOSAL_TTL_SECONDS,
        );
        await editStatus(
          data,
          proposalText(locale, deps.i18n, proposal),
          proposalKeyboard(locale, deps.i18n, post.number, proposal),
        );
      } else if (data.op === "headlines") {
        if (!data.postId) throw new Error("ai headlines input missing");
        const post = await deps.posts.getPostForSystem(data.postId);
        if (!postEditable(post)) {
          await refund(data, consumedAt, log);
          await failWithKey(data, locale, "integrations-ai-post-not-editable");
          return { skipped: "post_not_editable" };
        }
        const prompt = buildHeadlinesPrompt({
          html: toLimitedHtml(post.content.text, post.content.entities),
        });
        usage = await deps.llmClient.complete({
          system: prompt.system,
          user: prompt.user,
          maxTokens: 400,
          json: true,
          userId: data.tenantId,
          temperature: 0.8,
        });
        const headlines = parseHeadlines(usage.text);
        if (!headlines) throw new LlmError("llm_invalid_output");
        const proposal: AiProposal = {
          op: "headlines",
          headlines,
          remaining: await deps.quota.remaining(data.tenantId, data.actorTelegramId, consumedAt),
        };
        await deps.redis.set(
          aiProposalKey(data.tenantId, post.id),
          JSON.stringify(proposal),
          "EX",
          AI_PROPOSAL_TTL_SECONDS,
        );
        await editStatus(
          data,
          proposalText(locale, deps.i18n, proposal),
          proposalKeyboard(locale, deps.i18n, post.number, proposal),
        );
      } else {
        if (!data.channelId) throw new Error("ai generate input missing");
        const brief = await deps.redis.get(aiBriefKey(data.requestId));
        if (brief) await deps.redis.del(aiBriefKey(data.requestId));
        if (!brief || brief.length > 2000) {
          await refund(data, consumedAt, log);
          await failWithKey(data, locale, "integrations-ai-error-failed");
          return { skipped: "brief_missing" };
        }
        const examples = await deps.posts.listRecentPublishedTexts(
          data.tenantId,
          data.channelId,
          5,
        );
        const prompt = buildGeneratePrompt({ brief, examples });
        usage = await deps.llmClient.complete({
          system: prompt.system,
          user: prompt.user,
          maxTokens: 2000,
          json: false,
          userId: data.tenantId,
          temperature: 0.7,
        });
        const parsed = parseLimitedHtml(usage.text);
        if (parsed.text.trim() === "") throw new LlmError("llm_invalid_output");
        const draft = await deps.posts.createDraftFromContent(
          tenant,
          data.channelId,
          emptyContent(parsed.text, parsed.entities),
          { source: "ai" },
        );
        await deps.posts.refreshPreview(tenant, draft.postId);
        const handle = await deps.getBotApi(data.botId);
        if (handle) {
          try {
            await handle.api.deleteMessage(data.statusChatId, data.statusMessageId);
          } catch {
            // The preview is already sent; a stale status message is harmless.
          }
        }
      }

      log.info(
        {
          promptTokens: usage?.promptTokens ?? 0,
          completionTokens: usage?.completionTokens ?? 0,
          durationMs: usage?.durationMs ?? 0,
          model: usage?.model ?? "",
        },
        "ai request completed",
      );
      return { completed: true };
    } catch (error) {
      await refund(data, consumedAt, log);
      const code = error instanceof LlmError ? error.code : "llm_unavailable";
      const safeError =
        error instanceof LlmError
          ? error
          : { name: error instanceof Error ? error.name : typeof error };
      log.error({ err: safeError, code }, "ai request failed");
      await failWithKey(
        data,
        locale,
        error instanceof LlmError ? errorKey(error.code) : "integrations-ai-error-failed",
      );
      return { failed: code };
    }
  }

  return {
    queue: "integrations",
    name: AI_JOB,
    handle: (job: Job) => process(job as Job<AiJobData>),
  };
}
