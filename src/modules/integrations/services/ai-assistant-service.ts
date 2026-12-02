import { randomUUID } from "node:crypto";

import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import {
  LlmError,
  type LlmClient,
  type LlmErrorCode,
  type LlmResult,
} from "../../../infrastructure/llm/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  DomainError,
  err,
  ok,
  systemClock,
  tenantLogContext,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { BotApiProvider, ChannelsApi, TenantDirectory } from "../../channels/index.js";
import {
  parseLimitedHtml,
  toLimitedHtml,
  type ContentEntity,
  type PostContentJson,
  type PostsApi,
} from "../../posts/index.js";
import type { AiShortener, AiShortenError } from "../../templates/index.js";
import { buildShortenPrompt, prependHeadline } from "../models/ai-prompts.js";
import type { LlmQuota } from "./llm-quota.js";

export const AI_JOB = "ai";
export const AI_PROPOSAL_TTL_SECONDS = 3600;
export const AI_BRIEF_TTL_SECONDS = 3600;

export interface AiJobData {
  readonly op: "shorten" | "headlines" | "generate";
  readonly requestId: string;
  readonly tenantId: string;
  readonly botId: string;
  readonly actorTelegramId: number;
  readonly postId?: string;
  readonly channelId?: string;
  readonly targetLength?: number;
  readonly statusChatId: number;
  readonly statusMessageId: number;
}

export type AiProposalContent = Pick<PostContentJson, "text" | "entities">;

export type AiProposal =
  | {
      readonly op: "shorten";
      readonly targetLength: number;
      readonly content: AiProposalContent;
      readonly remaining: number;
    }
  | {
      readonly op: "headlines";
      readonly headlines: readonly string[];
      readonly remaining: number;
    };

export type ShortenTextError = "quota_exceeded" | "too_long" | LlmErrorCode;

export interface ShortenTextSuccess {
  readonly text: string;
  readonly entities: ContentEntity[];
  readonly usage: LlmResult;
  readonly remaining: number;
}

export interface AiAssistantService {
  isEnabled(): boolean;
  requestShorten(
    tenant: TenantContext,
    postNumber: number,
    targetLength: number,
    origin: "menu" | "overflow",
  ): Promise<Result<{ requestId: string }, DomainError>>;
  requestHeadlines(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<{ requestId: string }, DomainError>>;
  requestGenerate(
    tenant: TenantContext,
    channelId: string,
    brief: string,
  ): Promise<Result<{ requestId: string }, DomainError>>;
  accept(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<{ postId: string; postNumber: number }, DomainError>>;
  pickHeadline(
    tenant: TenantContext,
    postNumber: number,
    index: number,
  ): Promise<Result<{ postId: string; postNumber: number }, DomainError>>;
  retry(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<{ requestId: string }, DomainError>>;
  discard(tenant: TenantContext, postNumber: number): Promise<Result<void, DomainError>>;
  shortenText(
    input: {
      tenantId: string;
      telegramUserId: number;
      text: string;
      entities: readonly ContentEntity[];
      maxLength: number;
    },
    options?: { quotaMode?: "consume" | "reserved"; now?: Date; refundOnError?: boolean },
  ): Promise<Result<ShortenTextSuccess, ShortenTextError>>;
  asShortener(): AiShortener;
}

export interface AiAssistantServiceDeps {
  readonly llmClient: LlmClient | undefined;
  readonly redis: Redis;
  readonly integrationsQueue: Queue;
  readonly posts: Pick<
    PostsApi,
    "getPostForEdit" | "replaceContent" | "refreshPreview" | "getPostForSystem"
  >;
  readonly channels: Pick<ChannelsApi, "requirePermission">;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly quota: LlmQuota;
  readonly i18n: I18n;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export function aiDisabledError(): DomainError {
  return new DomainError("ai_disabled", "integrations-ai-disabled");
}

export function aiQuotaError(limit: number): DomainError {
  return new DomainError("ai_quota_exceeded", "integrations-ai-quota-exceeded", { limit });
}

export function aiFailedError(): DomainError {
  return new DomainError("ai_failed", "integrations-ai-error-failed");
}

export function aiExpiredError(): DomainError {
  return new DomainError("ai_proposal_expired", "common-error-expired");
}

export function aiPostNotEditableError(): DomainError {
  return new DomainError("ai_post_not_editable", "integrations-ai-post-not-editable");
}

export function aiProposalKey(tenantId: string, postId: string): string {
  return `ai:proposal:${tenantId}:${postId}`;
}

export function aiBriefKey(requestId: string): string {
  return `ai:brief:${requestId}`;
}

function editableStatus(status: string): boolean {
  return !["published", "publishing", "deleted"].includes(status);
}

function isProposal(value: unknown): value is AiProposal {
  if (value === null || typeof value !== "object") return false;
  const proposal = value as Partial<AiProposal>;
  return proposal.op === "shorten" || proposal.op === "headlines";
}

function shortenErrorOf(error: ShortenTextError): AiShortenError {
  if (error === "quota_exceeded") return "quota_exceeded";
  if (error === "llm_rate_limited") return "rate_limited";
  if (error === "too_long") return "too_long";
  return "failed";
}

/** AI editor actions: request enqueueing, proposals and the templates overflow shortener. */
export function createAiAssistantService(deps: AiAssistantServiceDeps): AiAssistantService {
  const log = deps.logger.child({ component: "ai-assistant" });
  const clock = deps.clock ?? systemClock;

  function enabled(): boolean {
    return deps.llmClient !== undefined;
  }

  async function refund(tenantId: string, userId: number, now: Date): Promise<void> {
    try {
      await deps.quota.refund(tenantId, userId, now);
    } catch (error) {
      log.warn({ err: error, tenantId }, "ai quota refund failed");
    }
  }

  async function consumeQuota(tenant: TenantContext) {
    const consumed = await deps.quota.consume(tenant.tenantId, tenant.actorTelegramId, clock.now());
    if (consumed.ok) return consumed;
    log.warn(
      { tenantId: tenant.tenantId, botId: tenant.botId, limit: consumed.limit },
      "ai quota exceeded",
    );
    return consumed;
  }

  async function sendWorkingMessage(tenant: TenantContext) {
    const handle = await deps.getBotApi(tenant.botId);
    if (!handle) return null;
    // A private chat id equals the Telegram user id; every AI entry point is private.
    const locale = await deps.directory.getUserLocale(tenant.actorTelegramId);
    return handle.api.sendMessage(
      tenant.actorTelegramId,
      deps.i18n.t(locale, "integrations-ai-working"),
    );
  }

  async function enqueue(
    tenant: TenantContext,
    input: {
      op: AiJobData["op"];
      postId?: string;
      channelId?: string;
      targetLength?: number;
      brief?: string;
      origin?: "menu" | "overflow";
    },
  ): Promise<Result<{ requestId: string }, DomainError>> {
    if (!enabled()) return err(aiDisabledError());
    const consumed = await consumeQuota(tenant);
    if (!consumed.ok) return err(aiQuotaError(consumed.limit));
    const consumedAt = clock.now();

    try {
      const status = await sendWorkingMessage(tenant);
      if (!status) {
        await refund(tenant.tenantId, tenant.actorTelegramId, consumedAt);
        return err(aiFailedError());
      }
      const requestId = randomUUID();
      if (input.brief !== undefined) {
        await deps.redis.set(aiBriefKey(requestId), input.brief, "EX", AI_BRIEF_TTL_SECONDS);
      }
      const payload: AiJobData = {
        op: input.op,
        requestId,
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        actorTelegramId: tenant.actorTelegramId,
        ...(input.postId ? { postId: input.postId } : {}),
        ...(input.channelId ? { channelId: input.channelId } : {}),
        ...(input.targetLength ? { targetLength: input.targetLength } : {}),
        statusChatId: tenant.actorTelegramId,
        statusMessageId: status.message_id,
      };
      await scheduleJob(deps.integrationsQueue, AI_JOB, payload, {
        jobId: jobIdFor(AI_JOB, requestId),
        delayMs: 0,
        attempts: 1,
      });
      log.info(
        {
          ...tenantLogContext(tenant),
          requestId,
          op: input.op,
          postId: input.postId,
          channelId: input.channelId,
          origin: input.origin,
        },
        "ai request queued",
      );
      return ok({ requestId });
    } catch (error) {
      await refund(tenant.tenantId, tenant.actorTelegramId, consumedAt);
      // Redis/client errors may mention command arguments; the name is enough here.
      log.error(
        { err: { name: error instanceof Error ? error.name : typeof error } },
        "ai request enqueue failed",
      );
      return err(aiFailedError());
    }
  }

  async function postForAi(tenant: TenantContext, postNumber: number) {
    const post = await deps.posts.getPostForEdit(tenant, postNumber);
    if (!post.ok) return post;
    if (!editableStatus(post.value.status)) return err(aiPostNotEditableError());
    return post;
  }

  async function readProposal(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<{ postId: string; postNumber: number; proposal: AiProposal }, DomainError>> {
    const post = await postForAi(tenant, postNumber);
    if (!post.ok) return err(post.error);
    const raw = await deps.redis.get(aiProposalKey(tenant.tenantId, post.value.postId));
    if (!raw) return err(aiExpiredError());
    try {
      const proposal = JSON.parse(raw) as unknown;
      if (!isProposal(proposal)) return err(aiExpiredError());
      return ok({ postId: post.value.postId, postNumber, proposal });
    } catch {
      return err(aiExpiredError());
    }
  }

  async function applyContent(
    tenant: TenantContext,
    postId: string,
    postNumber: number,
    content: AiProposalContent,
  ): Promise<Result<{ postId: string; postNumber: number }, DomainError>> {
    const loaded = await deps.posts.getPostForSystem(postId);
    if (!loaded?.content) return err(aiExpiredError());
    if (!editableStatus(loaded.status)) return err(aiPostNotEditableError());
    const replaced = await deps.posts.replaceContent(tenant, postId, {
      ...loaded.content,
      text: content.text,
      entities: [...content.entities],
    });
    if (!replaced.ok) return err(replaced.error);
    await deps.redis.del(aiProposalKey(tenant.tenantId, postId));
    log.info({ ...tenantLogContext(tenant), postId, postNumber }, "ai proposal applied");
    return ok({ postId, postNumber });
  }

  async function shortenText(
    input: {
      tenantId: string;
      telegramUserId: number;
      text: string;
      entities: readonly ContentEntity[];
      maxLength: number;
    },
    options: { quotaMode?: "consume" | "reserved"; now?: Date; refundOnError?: boolean } = {},
  ): Promise<Result<ShortenTextSuccess, ShortenTextError>> {
    if (!deps.llmClient) return err("llm_unavailable");
    const now = options.now ?? clock.now();
    const quotaMode = options.quotaMode ?? "consume";
    if (quotaMode === "consume") {
      const consumed = await deps.quota.consume(input.tenantId, input.telegramUserId, now);
      if (!consumed.ok) {
        log.warn({ tenantId: input.tenantId, limit: consumed.limit }, "ai quota exceeded");
        return err("quota_exceeded");
      }
    }
    const shouldRefund = options.refundOnError ?? true;
    const refundOnError = async <T extends ShortenTextError>(code: T) => {
      if (shouldRefund) await refund(input.tenantId, input.telegramUserId, now);
      return err(code);
    };

    try {
      const html = toLimitedHtml(input.text, input.entities);
      const prompt = buildShortenPrompt({ html, targetLength: input.maxLength });
      const complete = (user: string) =>
        deps.llmClient!.complete({
          system: prompt.system,
          user,
          maxTokens: 1500,
          json: false,
          userId: input.tenantId,
          temperature: 0.3,
        });
      let usage = await complete(prompt.user);
      let parsed = parseLimitedHtml(usage.text);
      if (parsed.text.trim() === "") throw new LlmError("llm_invalid_output");
      if (parsed.text.length > input.maxLength) {
        log.warn(
          { tenantId: input.tenantId, length: parsed.text.length, limit: input.maxLength },
          "ai result too long",
        );
        usage = await complete(
          `${prompt.user}\n\nthe previous answer had ${parsed.text.length} characters; the limit is ${input.maxLength} characters.`,
        );
        parsed = parseLimitedHtml(usage.text);
        if (parsed.text.trim() === "") throw new LlmError("llm_invalid_output");
      }
      if (parsed.text.length > input.maxLength) return refundOnError("too_long");
      return ok({
        text: parsed.text,
        entities: parsed.entities,
        usage,
        remaining: await deps.quota.remaining(input.tenantId, input.telegramUserId, now),
      });
    } catch (error) {
      if (error instanceof LlmError) return refundOnError(error.code);
      if (shouldRefund) await refund(input.tenantId, input.telegramUserId, now);
      throw error;
    }
  }

  const service: AiAssistantService = {
    isEnabled: enabled,

    async requestShorten(tenant, postNumber, targetLength, origin) {
      const post = await postForAi(tenant, postNumber);
      if (!post.ok) return err(post.error);
      return enqueue(tenant, {
        op: "shorten",
        postId: post.value.postId,
        targetLength,
        origin,
      });
    },

    async requestHeadlines(tenant, postNumber) {
      const post = await postForAi(tenant, postNumber);
      if (!post.ok) return err(post.error);
      return enqueue(tenant, { op: "headlines", postId: post.value.postId });
    },

    async requestGenerate(tenant, channelId, brief) {
      if (!enabled()) return err(aiDisabledError());
      const permission = await deps.channels.requirePermission(tenant, channelId, "create");
      if (!permission.ok) return err(permission.error);
      return enqueue(tenant, { op: "generate", channelId, brief });
    },

    async accept(tenant, postNumber) {
      const current = await readProposal(tenant, postNumber);
      if (!current.ok) return err(current.error);
      if (current.value.proposal.op !== "shorten") return err(aiExpiredError());
      return applyContent(tenant, current.value.postId, postNumber, current.value.proposal.content);
    },

    async pickHeadline(tenant, postNumber, index) {
      const current = await readProposal(tenant, postNumber);
      if (!current.ok) return err(current.error);
      if (current.value.proposal.op !== "headlines") return err(aiExpiredError());
      const headline = current.value.proposal.headlines[index];
      if (!headline) return err(aiExpiredError());
      const post = await deps.posts.getPostForEdit(tenant, postNumber);
      if (!post.ok) return err(post.error);
      const content = prependHeadline(post.value.content, headline);
      return applyContent(tenant, current.value.postId, postNumber, {
        text: content.text,
        entities: content.entities,
      });
    },

    async retry(tenant, postNumber) {
      const current = await readProposal(tenant, postNumber);
      if (!current.ok) return err(current.error);
      const proposal = current.value.proposal;
      const requested =
        proposal.op === "shorten"
          ? await service.requestShorten(tenant, postNumber, proposal.targetLength, "menu")
          : await service.requestHeadlines(tenant, postNumber);
      if (requested.ok) {
        await deps.redis.del(aiProposalKey(tenant.tenantId, current.value.postId));
      }
      return requested;
    },

    async discard(tenant, postNumber) {
      const current = await readProposal(tenant, postNumber);
      if (!current.ok) return err(current.error);
      await deps.redis.del(aiProposalKey(tenant.tenantId, current.value.postId));
      return ok(undefined);
    },

    shortenText,

    asShortener() {
      return {
        enabled: enabled(),
        async shorten(request) {
          if (!enabled()) return err("disabled");
          const shortened = await shortenText(request);
          if (!shortened.ok) return err(shortenErrorOf(shortened.error));
          return ok({ text: shortened.value.text, entities: shortened.value.entities });
        },
      };
    },
  };

  return service;
}
