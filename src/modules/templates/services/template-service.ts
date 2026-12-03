import { access } from "node:fs/promises";

import type { SignedTokenCodec } from "../../../infrastructure/crypto/index.js";
import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotRateLimiter, RateLimitChatType } from "../../../infrastructure/queue/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import {
  DAY_MS,
  DomainError,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type {
  BotApiProvider,
  ChannelKind,
  ChannelsApi,
  TenantDirectory,
} from "../../channels/index.js";
import type {
  ContentIssue,
  PostContentJson,
  PostRenderHooks,
  PostsApi,
  RenderedPost,
  RenderWarning,
} from "../../posts/index.js";
import {
  applyTemplate,
  commentsUrl,
  toInlineKeyboard,
  type TemplateView,
} from "../models/apply-template.js";
import {
  postDefaultsSchema,
  reactionsSchema,
  signatureSchema,
  templateButtonRowsSchema,
  type PostDefaultsValue,
  type SignatureValue,
  type StoredButton,
  type StoredKeyboard,
  type TemplateButtonRow,
  type TemplateProfile,
} from "../models/template-values.js";
import type { TemplateStore } from "../repositories/template-store.js";
import type { TemplatePatch } from "../repositories/template-repository.js";

/** A channel template as the menus see it; an empty one when nothing was saved. */
export interface TemplateState extends TemplateView {
  readonly channelId: string;
  readonly profile: TemplateProfile;
  readonly trackClicks: boolean;
}

export interface PostDefaultsState {
  readonly options: PostDefaultsValue;
  readonly templateEnabled: boolean;
}

export type DefaultsPatch = Partial<PostDefaultsValue> & { readonly templateEnabled?: boolean };

type WriteResult = Promise<Result<TemplateState, DomainError>>;

export interface TemplateService {
  getTemplate(
    tenant: Pick<TenantContext, "tenantId">,
    channelId: string,
    profile: TemplateProfile,
  ): Promise<TemplateState>;
  setSignature(
    tenant: TenantContext,
    channelId: string,
    profile: TemplateProfile,
    value: SignatureValue,
  ): WriteResult;
  clearSignature(tenant: TenantContext, channelId: string, profile: TemplateProfile): WriteResult;
  setButtons(
    tenant: TenantContext,
    channelId: string,
    profile: TemplateProfile,
    rows: readonly TemplateButtonRow[],
  ): WriteResult;
  clearButtons(tenant: TenantContext, channelId: string, profile: TemplateProfile): WriteResult;
  toggleComments(tenant: TenantContext, channelId: string, profile: TemplateProfile): WriteResult;
  setReactions(
    tenant: TenantContext,
    channelId: string,
    profile: TemplateProfile,
    emojis: readonly string[],
  ): WriteResult;
  clearReactions(tenant: TenantContext, channelId: string, profile: TemplateProfile): WriteResult;
  getDefaults(
    tenant: TenantContext,
    channelId: string,
    profile: TemplateProfile,
  ): Promise<PostDefaultsState>;
  setDefaults(
    tenant: TenantContext,
    channelId: string,
    profile: TemplateProfile,
    patch: DefaultsPatch,
  ): Promise<Result<PostDefaultsState, DomainError>>;
  /** Implementation of the posts rendering port. */
  readonly renderHooks: PostRenderHooks;
}

/** Hidden text and quiz of a post (Task 32 fills this in). */
export interface PostExtras {
  readonly hidden?: { readonly buttonText: string };
  readonly quiz?: { readonly options: readonly string[] };
}

export interface TemplateServiceDeps {
  readonly store: TemplateStore;
  readonly posts: Pick<PostsApi, "validateContent">;
  readonly channels: Pick<ChannelsApi, "getChannel" | "requirePermission">;
  readonly directory: Pick<TenantDirectory, "listTenantAdminIds" | "getUserLocale">;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: Pick<BotRateLimiter, "acquire">;
  readonly i18n: I18n;
  readonly defaultLocale: Locale;
  readonly logger: Logger;
  readonly extras?: (tenantId: string, postId: string) => Promise<PostExtras>;
  /** Link-preview long posts (Task 33); absent in isolated service tests. */
  readonly longFormat?: {
    readonly publicBaseUrl: string | undefined;
    readonly mediaDir: string;
    readonly codec: SignedTokenCodec;
    readonly clock?: Clock;
  };
}

export const templateErrors = {
  forbidden: () => new DomainError("template_forbidden", "templates-forbidden"),
  invalid: (field: string) => new DomainError("template_invalid", `templates-invalid-${field}`),
  channelNotFound: () => new DomainError("channel_not_found", "channels-error-not-found"),
  noDiscussion: () => new DomainError("template_no_discussion", "templates-comments-no-discussion"),
} as const;

/** Rendered keyboards kept between `render(publish)` and `afterPublish` of one job. */
const PENDING_LIMIT = 1_000;

function rateLimitChatType(kind: ChannelKind): RateLimitChatType {
  if (kind === "channel") return "channel";
  return kind === "group" ? "group" : "supergroup";
}

function emptyTemplate(channelId: string, profile: TemplateProfile): TemplateState {
  return {
    channelId,
    profile,
    signature: null,
    buttons: [],
    reactions: [],
    commentsButton: false,
    trackClicks: false,
  };
}

export function createTemplateService(deps: TemplateServiceDeps): TemplateService {
  const { store, channels } = deps;
  const log = deps.logger.child({ component: "templates" });
  const extras = deps.extras ?? (() => Promise.resolve({}));
  const pending = new Map<string, { keyboard: StoredKeyboard; emojis: readonly string[] }>();

  async function getTemplate(
    tenant: Pick<TenantContext, "tenantId">,
    channelId: string,
    profile: TemplateProfile,
  ): Promise<TemplateState> {
    const row = await store.findTemplate({ tenantId: tenant.tenantId, channelId, profile });
    if (!row) return emptyTemplate(channelId, profile);
    return {
      channelId,
      profile,
      signature: row.signature,
      buttons: row.buttons,
      reactions: row.reactions,
      commentsButton: row.commentsButton,
      trackClicks: row.trackClicks,
    };
  }

  async function write(
    tenant: TenantContext,
    channelId: string,
    profile: TemplateProfile,
    field: string,
    patch: TemplatePatch,
  ): WriteResult {
    const allowed = await channels.requirePermission(tenant, channelId, "manage_templates");
    if (!allowed.ok) return err(templateErrors.forbidden());
    await store.upsertTemplate({ tenantId: tenant.tenantId, channelId, profile }, patch);
    log.info(
      { tenantId: tenant.tenantId, botId: tenant.botId, channelId, profile, field },
      "template updated",
    );
    return ok(await getTemplate(tenant, channelId, profile));
  }

  async function getDefaults(
    tenant: Pick<TenantContext, "tenantId">,
    channelId: string,
    profile: TemplateProfile,
  ): Promise<PostDefaultsState> {
    const row = await store.findDefaults({ tenantId: tenant.tenantId, channelId, profile });
    return { options: row?.options ?? {}, templateEnabled: row?.templateEnabled ?? true };
  }

  async function ownerLocale(tenantId: string): Promise<Locale> {
    const [owner] = await deps.directory.listTenantAdminIds(tenantId);
    return owner === undefined ? deps.defaultLocale : deps.directory.getUserLocale(owner);
  }

  function remember(
    postId: string,
    value: { keyboard: StoredKeyboard; emojis: readonly string[] },
  ) {
    pending.delete(postId);
    pending.set(postId, value);
    if (pending.size > PENDING_LIMIT) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
  }

  /** Carries publish-time URL rewrites into the stored keyboard without losing callback metadata. */
  function withPublishedUrls(
    keyboard: StoredKeyboard,
    urlButtons: readonly (readonly { readonly text: string; readonly url: string }[])[] | undefined,
  ): StoredKeyboard {
    if (!urlButtons) return keyboard;
    const replacements = urlButtons.flat();
    let next = 0;
    return keyboard.map((row) =>
      row.map((button) => {
        if (button.kind !== "url") return button;
        const replacement = replacements[next];
        next += 1;
        return replacement ? { ...button, url: replacement.url } : button;
      }),
    );
  }

  const renderHooks: PostRenderHooks = {
    async render(input) {
      const identity: RenderedPost = {
        content: input.content,
        keyboard: input.content.buttons.map((row) =>
          row.map((button) => ({ text: button.text, url: button.url })),
        ),
        warnings: [],
      };
      if (!input.channelId) return ok(identity);
      const [template, postExtras] = await Promise.all([
        getTemplate(input, input.channelId, input.kind),
        input.skipPostExtras ? Promise.resolve({}) : extras(input.tenantId, input.postId),
      ]);
      const applied = applyTemplate<PostContentJson>({
        content: input.content,
        template,
        templateEnabled: input.options.templateEnabled !== false,
        postNumber: input.postNumber,
        purpose: input.purpose,
        ...postExtras,
        validate: (content) =>
          deps.posts.validateContent(content, {
            longFormat: input.options.longFormat ?? "none",
          }),
      });
      if (!applied.ok) {
        log.debug(
          {
            postId: input.postId,
            purpose: input.purpose,
            issues: applied.error.map((i) => i.code),
          },
          "template render blocked",
        );
        return err(applied.error as ContentIssue[]);
      }
      let { content } = applied.value;
      let warnings: RenderWarning[] = [...applied.value.warnings];
      const { keyboard } = applied.value;
      if ((input.options.longFormat ?? "none") === "rich") {
        const [first, ...rest] = content.media;
        if (first && (rest.length > 0 || (first.type !== "photo" && first.type !== "video"))) {
          warnings = [...warnings, "rich_media_dropped"];
        }
      }
      if ((input.options.longFormat ?? "none") === "link_preview") {
        const lf = deps.longFormat;
        const file = lf ? `${lf.mediaDir}/previews/${input.postId}.jpg` : "";
        const exists = lf?.publicBaseUrl
          ? await access(file).then(
              () => true,
              () => false,
            )
          : false;
        if (!lf?.publicBaseUrl || !exists) {
          return err([
            { code: "preview_image_missing", severity: "error", params: {} } as ContentIssue,
          ]);
        }
        const clock = lf.clock ?? systemClock;
        const expiresAt = new Date(clock.now().getTime() + 30 * DAY_MS);
        content = {
          ...content,
          linkPreview: {
            url: `${lf.publicBaseUrl.replace(/\/+$/, "")}/m/${lf.codec.sign(input.postId, expiresAt)}`,
            preferLargeMedia: true,
            showAboveText: true,
          },
        };
      }
      const emojis = template.reactions;
      if (input.purpose === "publish") remember(input.postId, { keyboard, emojis });
      log.debug(
        { postId: input.postId, purpose: input.purpose, rows: keyboard.length, warnings },
        "template rendered",
      );
      return ok({
        content,
        keyboard: toInlineKeyboard(keyboard, {
          postNumber: input.postNumber,
          emojis,
          purpose: input.purpose,
        }),
        warnings,
      });
    },

    async afterPublish(input) {
      const rendered = pending.get(input.postId);
      pending.delete(input.postId);
      if (!rendered) {
        log.debug({ postId: input.postId }, "after-publish skipped: no rendered keyboard");
        return;
      }
      const [messageId] = input.messageIds;
      if (messageId === undefined || input.messageIds.length > 1) return;
      const tenant = { tenantId: input.tenantId };
      const template = await getTemplate(tenant, input.channelId, input.kind);
      let keyboard = withPublishedUrls(rendered.keyboard, input.urlButtons);

      if (template.commentsButton) {
        const channel = await channels.getChannel(tenant, input.channelId);
        if (!channel || channel.kind !== "channel" || channel.discussionChatId === null) {
          log.debug(
            { postId: input.postId, reason: "no_discussion_chat" },
            "comments button skipped",
          );
        } else {
          const text = deps.i18n.t(await ownerLocale(input.tenantId), "templates-comments-button");
          const row: StoredButton[] = [
            {
              kind: "url",
              text,
              url: commentsUrl({
                username: channel.username,
                telegramChatId: channel.telegramChatId,
                messageId,
              }),
            },
          ];
          const withComments = [...keyboard, row];
          const attached = await attachKeyboard(input, channel.kind, withComments, rendered.emojis);
          if (attached) {
            keyboard = withComments;
            log.info(
              { postId: input.postId, channelId: input.channelId },
              "comments button attached",
            );
          }
        }
      }

      if (keyboard.length > 0) {
        await store.storeKeyboard({
          postId: input.postId,
          tenantId: input.tenantId,
          chatId: input.chatId,
          messageId,
          rows: keyboard,
        });
      }
      if (
        rendered.emojis.length > 0 &&
        keyboard.some((row) => row.some((b) => b.kind === "reaction"))
      ) {
        await store.initCounters({
          postId: input.postId,
          tenantId: input.tenantId,
          emojis: rendered.emojis,
        });
      }
    },

    async defaultOptions(input) {
      const defaults = await getDefaults(input, input.channelId, input.profile);
      return { ...defaults.options, templateEnabled: defaults.templateEnabled };
    },
    menuRows: () => Promise.resolve([]),
    cardLines: () => Promise.resolve([]),
    issueActions: () => Promise.resolve([]),
  };

  /** Edits the published message's keyboard; false when skipped or rejected. */
  async function attachKeyboard(
    input: {
      postId: string;
      botId: string;
      chatId: number;
      postNumber: number;
      messageIds: readonly number[];
    },
    kind: ChannelKind,
    keyboard: StoredKeyboard,
    emojis: readonly string[],
  ): Promise<boolean> {
    const decision = await deps.rateLimiter.acquire(
      input.botId,
      input.chatId,
      rateLimitChatType(kind),
    );
    if (!decision.ok) {
      log.warn(
        { postId: input.postId, waitMs: decision.waitMs },
        "comments button skipped: rate limited",
      );
      return false;
    }
    const handle = await deps.getBotApi(input.botId);
    if (!handle) return false;
    try {
      await handle.api.editMessageReplyMarkup(input.chatId, input.messageIds[0] ?? 0, {
        reply_markup: {
          inline_keyboard: toInlineKeyboard(keyboard, {
            postNumber: input.postNumber,
            emojis,
            purpose: "publish",
          }),
        },
      });
      return true;
    } catch (error) {
      const described = describeTelegramError(error);
      log.warn(
        {
          postId: input.postId,
          error_code: described.errorCode,
          description: described.description,
        },
        "editMessageReplyMarkup failed",
      );
      return false;
    }
  }

  return {
    getTemplate,
    async setSignature(tenant, channelId, profile, value) {
      const parsed = signatureSchema.safeParse(value);
      if (!parsed.success) return err(templateErrors.invalid("signature"));
      return write(tenant, channelId, profile, "signature", { signature: parsed.data });
    },
    clearSignature: (tenant, channelId, profile) =>
      write(tenant, channelId, profile, "signature", { signature: null }),
    async setButtons(tenant, channelId, profile, rows) {
      const parsed = templateButtonRowsSchema.safeParse(rows);
      if (!parsed.success) return err(templateErrors.invalid("buttons"));
      return write(tenant, channelId, profile, "buttons", { buttons: parsed.data });
    },
    clearButtons: (tenant, channelId, profile) =>
      write(tenant, channelId, profile, "buttons", { buttons: [] }),
    async toggleComments(tenant, channelId, profile) {
      const current = await getTemplate(tenant, channelId, profile);
      if (!current.commentsButton) {
        const channel = await channels.getChannel(tenant, channelId);
        if (!channel) return err(templateErrors.channelNotFound());
        if (channel.kind !== "channel" || channel.discussionChatId === null) {
          return err(templateErrors.noDiscussion());
        }
      }
      return write(tenant, channelId, profile, "comments", {
        commentsButton: !current.commentsButton,
      });
    },
    async setReactions(tenant, channelId, profile, emojis) {
      const parsed = reactionsSchema.safeParse(emojis);
      if (!parsed.success || parsed.data.length === 0)
        return err(templateErrors.invalid("reactions"));
      return write(tenant, channelId, profile, "reactions", { reactions: parsed.data });
    },
    clearReactions: (tenant, channelId, profile) =>
      write(tenant, channelId, profile, "reactions", { reactions: [] }),
    getDefaults,
    async setDefaults(tenant, channelId, profile, patch) {
      const allowed = await channels.requirePermission(tenant, channelId, "manage_templates");
      if (!allowed.ok) return err(templateErrors.forbidden());
      const current = await getDefaults(tenant, channelId, profile);
      const { templateEnabled, ...optionsPatch } = patch;
      const parsed = postDefaultsSchema.safeParse({ ...current.options, ...optionsPatch });
      if (!parsed.success) return err(templateErrors.invalid("defaults"));
      const options: PostDefaultsValue = parsed.data;
      if (options.pin !== true)
        delete (options as { unpinAfterMinutes?: unknown }).unpinAfterMinutes;
      const saved = await store.upsertDefaults(
        { tenantId: tenant.tenantId, channelId, profile },
        { options, templateEnabled: templateEnabled ?? current.templateEnabled },
      );
      log.info(
        { tenantId: tenant.tenantId, botId: tenant.botId, channelId, profile, field: "defaults" },
        "template updated",
      );
      return ok({ options: saved.options, templateEnabled: saved.templateEnabled });
    },
    renderHooks,
  };
}
