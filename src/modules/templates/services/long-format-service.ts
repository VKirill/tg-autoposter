import type { Queue } from "bullmq";
import type { InlineKeyboardButton } from "grammy/types";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { jobIdFor, scheduleJob } from "../../../infrastructure/queue/index.js";
import {
  encodeCallbackData,
  err,
  ok,
  type DomainError,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ContentIssue, EditablePost, PostContentJson, PostsApi } from "../../posts/index.js";
import type { AiShortener } from "../index.js";

export type LongFormat = "none" | "link_preview" | "rich";
export type LongFormatChoice = "link_preview" | "rich" | "edit" | "ai";

export interface AvailableLongFormat {
  readonly format: LongFormatChoice;
  readonly enabled: boolean;
  readonly reasonKey?: string;
}

export interface LongFormatReply {
  readonly key: string;
  readonly params?: Record<string, string | number>;
}

type PostsForLongFormat = Pick<
  PostsApi,
  | "findPostByNumber"
  | "getPostContent"
  | "getPostForEdit"
  | "refreshPreview"
  | "startContentEdit"
  | "setLongFormat"
>;

export interface LongFormatServiceDeps {
  readonly posts: PostsForLongFormat;
  readonly mediaQueue: Queue;
  readonly integrationsQueue: Queue;
  readonly publicBaseUrl: string | undefined;
  readonly richMessagesEnabled: boolean;
  readonly aiShortener: AiShortener;
  readonly i18n: I18n;
  readonly logger: Logger;
  /** 1024 minus the signature and its blank lines for this post. */
  readonly captionLimit: (post: EditablePost) => Promise<number>;
}

export interface LongFormatService {
  availableFormats(
    post: { readonly longFormat?: LongFormat },
    content: PostContentJson,
  ): AvailableLongFormat[];
  issueActions(input: {
    tenantId: string;
    postId: string;
    postNumber: number;
    issues: readonly ContentIssue[];
    locale: string;
  }): Promise<InlineKeyboardButton[][]>;
  chooseLinkPreview(
    tenant: TenantContext,
    postNo: number,
  ): Promise<Result<LongFormatReply, DomainError>>;
  chooseRich(tenant: TenantContext, postNo: number): Promise<Result<LongFormatReply, DomainError>>;
  chooseEdit(tenant: TenantContext, postNo: number): Promise<Result<LongFormatReply, DomainError>>;
  chooseAi(tenant: TenantContext, postNo: number): Promise<Result<LongFormatReply, DomainError>>;
  off(tenant: TenantContext, postNo: number): Promise<Result<LongFormatReply, DomainError>>;
  /** Fluent key explaining a disabled chooser button, for stale alert callbacks. */
  disabledReason(tenant: TenantContext, postNo: number, format: string): Promise<string>;
}

const ACTION: Record<LongFormatChoice, string> = {
  link_preview: "lp",
  rich: "rc",
  edit: "ed",
  ai: "ai",
};

const LABEL: Record<LongFormatChoice, string> = {
  link_preview: "templates-long-preview",
  rich: "templates-long-rich",
  edit: "templates-long-edit",
  ai: "templates-long-ai",
};

/** Chooser and actions for captions over Telegram's 1024-character media limit. */
export function createLongFormatService(deps: LongFormatServiceDeps): LongFormatService {
  const log = deps.logger.child({ component: "long-format" });

  async function editable(tenant: TenantContext, postNo: number) {
    return deps.posts.getPostForEdit(tenant, postNo);
  }

  async function choose(
    tenant: TenantContext,
    postNo: number,
    format: LongFormatChoice | "none",
    run: (post: EditablePost) => Promise<LongFormatReply>,
  ): Promise<Result<LongFormatReply, DomainError>> {
    const post = await editable(tenant, postNo);
    if (!post.ok) return err(post.error);
    const reply = await run(post.value);
    log.info(
      { tenantId: tenant.tenantId, botId: tenant.botId, postId: post.value.postId, format },
      "long format chosen",
    );
    return ok(reply);
  }

  return {
    availableFormats(_post, content) {
      const onePhoto = content.media.length === 1 && content.media[0]?.type === "photo";
      const formats: AvailableLongFormat[] = [
        {
          format: "link_preview",
          enabled: deps.publicBaseUrl !== undefined && onePhoto,
          ...(deps.publicBaseUrl === undefined
            ? { reasonKey: "templates-long-preview-needs-url" }
            : !onePhoto
              ? { reasonKey: "templates-long-preview-needs-photo" }
              : {}),
        },
      ];
      if (deps.richMessagesEnabled) formats.push({ format: "rich", enabled: true });
      formats.push({ format: "edit", enabled: true });
      if (deps.aiShortener.enabled) formats.push({ format: "ai", enabled: true });
      return formats;
    },

    async issueActions(input) {
      const [post, content] = await Promise.all([
        deps.posts.findPostByNumber(input.tenantId, input.postNumber),
        deps.posts.getPostContent(input.tenantId, input.postId),
      ]);
      if (!post || !content) return [];
      const active = (post.longFormat ?? "none") !== "none";
      const captionTooLong =
        input.issues.some((issue) => issue.code === "caption_too_long") ||
        (content.media.length > 0 && content.text.length > 1024);
      if (!captionTooLong && !active) return [];
      const rows: InlineKeyboardButton[][] = captionTooLong
        ? this.availableFormats(post, content).map((format) => [
            {
              text: deps.i18n.t(input.locale as Locale, LABEL[format.format]),
              callback_data: encodeCallbackData(
                "lf",
                input.postNumber,
                format.enabled ? ACTION[format.format] : `x.${format.format}`,
              ),
            },
          ])
        : [];
      if (active) {
        rows.push([
          {
            text: deps.i18n.t(input.locale as Locale, "templates-long-off"),
            callback_data: encodeCallbackData("lf", input.postNumber, "off"),
          },
        ]);
      }
      return rows;
    },

    chooseLinkPreview(tenant, postNo) {
      return choose(tenant, postNo, "link_preview", async (post) => {
        await scheduleJob(
          deps.mediaQueue,
          "preview-image",
          { postId: post.postId },
          { jobId: jobIdFor("preview-image", post.postId), delayMs: 0 },
        );
        return { key: "templates-long-preview-preparing" };
      });
    },

    chooseRich(tenant, postNo) {
      return choose(tenant, postNo, "rich", async (post) => {
        const changed = await deps.posts.setLongFormat(tenant, post.postId, "rich");
        if (!changed.ok) throw changed.error;
        await deps.posts.refreshPreview(tenant, post.postId);
        return { key: "templates-saved" };
      });
    },

    chooseEdit(tenant, postNo) {
      return choose(tenant, postNo, "edit", async (post) => {
        const started = await deps.posts.startContentEdit(tenant, post.postId);
        if (!started.ok) throw started.error;
        return {
          key: "templates-long-edit-hint",
          params: {
            length: post.content.text.length,
            max: await deps.captionLimit(post),
          },
        };
      });
    },

    chooseAi(tenant, postNo) {
      return choose(tenant, postNo, "ai", async (post) => {
        await scheduleJob(
          deps.integrationsQueue,
          "ai-shorten",
          { postId: post.postId, telegramUserId: tenant.actorTelegramId },
          { jobId: jobIdFor("ai-shorten", post.postId), delayMs: 0 },
        );
        return { key: "templates-long-ai-working" };
      });
    },

    async disabledReason(tenant, postNo, format) {
      if (format === "ai") return "templates-long-ai-disabled";
      if (format === "rich") return "templates-long-ai-disabled";
      const post = await editable(tenant, postNo);
      if (!post.ok) return "templates-long-preview-needs-photo";
      const item = this.availableFormats({ longFormat: "none" }, post.value.content).find(
        (candidate) => candidate.format === format,
      );
      return item?.reasonKey ?? "templates-long-preview-needs-photo";
    },

    off(tenant, postNo) {
      return choose(tenant, postNo, "none", async (post) => {
        const changed = await deps.posts.setLongFormat(tenant, post.postId, "none");
        if (!changed.ok) throw changed.error;
        await deps.posts.refreshPreview(tenant, post.postId);
        return { key: "templates-long-off" };
      });
    },
  };
}
