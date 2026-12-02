import type { Logger } from "../../../infrastructure/logger/index.js";
import type { DomainError } from "../../../shared/index.js";
import {
  err,
  ok,
  tenantLogContext,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { BotApiProvider, TenantDirectory } from "../../channels/index.js";
import type { ContentIssue } from "../models/post-content.js";
import type { PostContentJson } from "../models/post-content-json.js";
import type { PostKind, PostStatus } from "../models/post-status.js";
import type { DraftService } from "./draft-service.js";
import { postErrors } from "./post-errors.js";
import type { PreviewService } from "./preview-service.js";

/** A post another module may change on behalf of the acting user. */
export interface EditablePost {
  readonly postId: string;
  readonly postNumber: number;
  readonly channelId: string | null;
  readonly kind: PostKind;
  readonly status: PostStatus;
  readonly content: PostContentJson;
}

export interface PostEditingApi {
  /** The post by number when the acting user may edit it. */
  getPostForEdit(
    tenant: TenantContext,
    postNumber: number,
  ): Promise<Result<EditablePost, DomainError>>;
  /** Sends the draft preview and its menu to the acting user again. */
  refreshPreview(tenant: TenantContext, postId: string): Promise<void>;
  /** Puts the user into the same edit flow as the ✏️ button of a draft. */
  startContentEdit(tenant: TenantContext, postId: string): Promise<Result<void, DomainError>>;
}

export interface PostEditingApiDeps {
  readonly drafts: Pick<DraftService, "loadPost" | "loadPostByNumber" | "canEdit">;
  readonly preview: Pick<PreviewService, "send">;
  readonly getBotApi: BotApiProvider;
  readonly directory: Pick<TenantDirectory, "getUserLocale">;
  readonly validate: (
    content: PostContentJson,
    options?: { longFormat?: "none" | "link_preview" | "rich" },
  ) => ContentIssue[];
  readonly setEditMode: (tenant: TenantContext, postId: string) => Promise<void>;
  readonly logger: Logger;
}

/** Permission-checked access to a post for the templates and integrations modules. */
export function createPostEditingApi(deps: PostEditingApiDeps): PostEditingApi {
  const log = deps.logger.child({ component: "post-editing-api" });

  return {
    async getPostForEdit(tenant, postNumber) {
      const loaded = await deps.drafts.loadPostByNumber(tenant, postNumber);
      if (!loaded?.note) return err(postErrors.notFound());
      if (!(await deps.drafts.canEdit(tenant, loaded.post))) {
        log.debug(
          { ...tenantLogContext(tenant), postId: loaded.post.id },
          "post edit refused: no permission",
        );
        return err(postErrors.forbidden());
      }
      return ok({
        postId: loaded.post.id,
        postNumber: loaded.post.number,
        channelId: loaded.post.channelId,
        kind: loaded.post.kind,
        status: loaded.post.status,
        content: loaded.note.content,
      });
    },

    async startContentEdit(tenant, postId) {
      const loaded = await deps.drafts.loadPost(tenant, postId);
      if (!loaded?.note) return err(postErrors.notFound());
      if (!(await deps.drafts.canEdit(tenant, loaded.post))) {
        return err(postErrors.forbidden());
      }
      await deps.setEditMode(tenant, postId);
      log.debug({ ...tenantLogContext(tenant), postId }, "content edit started");
      return ok(undefined);
    },

    async refreshPreview(tenant, postId) {
      const loaded = await deps.drafts.loadPost(tenant, postId);
      if (!loaded?.note) {
        log.debug({ ...tenantLogContext(tenant), postId }, "preview refresh skipped: no post");
        return;
      }
      const handle = await deps.getBotApi(tenant.botId);
      if (!handle) {
        log.warn({ ...tenantLogContext(tenant), postId }, "preview refresh skipped: bot missing");
        return;
      }
      const locale = await deps.directory.getUserLocale(tenant.actorTelegramId);
      await deps.preview.send(handle, tenant.actorTelegramId, {
        post: loaded.post,
        note: loaded.note,
        channel: loaded.channel,
        issues: deps.validate(loaded.note.content, {
          longFormat: loaded.post.options.longFormat ?? "none",
        }),
        locale,
        tenant,
      });
      log.debug({ ...tenantLogContext(tenant), postId }, "preview refreshed");
    },
  };
}
