import type { Queue } from "bullmq";
import type { Composer } from "grammy";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type {
  BotRateLimiter,
  JobRegistration,
  SchedulerRegistration,
} from "../../infrastructure/queue/index.js";
import type { SignedTokenCodec } from "../../infrastructure/crypto/index.js";
import type { BotContext, MenuSection } from "../../infrastructure/telegram/index.js";
import type { FastifyInstance } from "fastify";
import type {
  BotApiProvider,
  ChannelCardSection,
  ChannelsApi,
  TenantDirectory,
} from "../channels/index.js";
import type { ContentEntity, PostRenderHooks, PostsApi } from "../posts/index.js";
import { err, type Result } from "../../shared/index.js";
import { createTemplatesComposer } from "./handlers/composer.js";
import { createLongFormatChooser } from "./handlers/long-format-chooser.js";
import { aiShortenJob } from "./jobs/ai-shorten-job.js";
import { previewImageJob } from "./jobs/preview-image-job.js";
import { registerMediaPreviewRoute } from "./routes/media-preview-route.js";
import { createLongFormatService } from "./services/long-format-service.js";
import { createPublicCallbacksComposer } from "./handlers/public-callbacks.js";
import { reactionsRefreshJob, type ReactionsRefreshStore } from "./jobs/reactions-refresh-job.js";
import { createInteractionStore } from "./repositories/interaction-store.js";
import { reactionRepository } from "./repositories/reaction-repository.js";
import { postKeyboardRepository } from "./repositories/post-keyboard-repository.js";
import { createTemplateStore } from "./repositories/template-store.js";
import {
  createInteractionService,
  type InteractionService,
} from "./services/interaction-service.js";
import { createTemplateService, type TemplateService } from "./services/template-service.js";
import {
  createWatermarkSettingsService,
  type WatermarkSettingsService,
} from "./services/watermark-settings-service.js";

export type {
  TemplateButton,
  TemplateButtonRow,
  TemplateProfile,
  WatermarkPosition,
  WatermarkValue,
} from "./models/template-values.js";
export { WATERMARK_POSITIONS } from "./models/template-values.js";
export {
  validateWatermarkSettings,
  watermarkSettingsHash,
  type WatermarkSettings,
} from "./models/watermark-settings.js";
export type { WatermarkSettingsService } from "./services/watermark-settings-service.js";
export type { InteractionService, InteractionStats } from "./services/interaction-service.js";
export type { TemplateService, TemplateState } from "./services/template-service.js";

export interface AiShortener {
  readonly enabled: boolean;
  shorten(request: {
    tenantId: string;
    telegramUserId: number;
    text: string;
    entities: readonly ContentEntity[];
    maxLength: number;
    locale: string;
  }): Promise<Result<{ text: string; entities: ContentEntity[] }, AiShortenError>>;
}

export type AiShortenError = "disabled" | "quota_exceeded" | "rate_limited" | "failed" | "too_long";

export const disabledAiShortener: AiShortener = {
  enabled: false,
  shorten: () => Promise.resolve(err("disabled")),
};

export interface TemplatesModuleDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly defaultLocale: Locale;
  readonly posts: Pick<
    PostsApi,
    | "validateContent"
    | "findPostByNumber"
    | "getPostContent"
    | "getPostForEdit"
    | "refreshPreview"
    | "replaceContent"
    | "startContentEdit"
    | "setLongFormat"
    | "getPostForSystem"
  >;
  readonly channels: ChannelsApi;
  readonly tenantDirectory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  /** Public reaction clicks enqueue throttled keyboard refreshes here. */
  readonly postLifecycleQueue: Pick<Queue, "add">;
  readonly mediaQueue: Queue;
  readonly integrationsQueue: Queue;
  readonly publicBaseUrl: string | undefined;
  readonly mediaDir: string;
  readonly richMessagesEnabled: boolean;
  readonly mediaPreviewCodec: SignedTokenCodec;
  readonly aiShortener: AiShortener;
  readonly apiRoot: string;
  /** Adds the 🎨 button to the channel card. */
  readonly registerChannelCardSection: (section: ChannelCardSection) => void;
}

export interface ReactionSummaryEntry {
  readonly label: string;
  readonly count: number;
}

export interface TemplatesModule {
  /** Reaction counters of a post as `{label, count}` rows in button order (Task 41). */
  readonly getReactionSummary: (
    tenantId: string,
    postId: string,
  ) => Promise<ReactionSummaryEntry[]>;
  readonly services: {
    readonly templates: TemplateService;
    readonly interactions: InteractionService;
    readonly watermarks: WatermarkSettingsService;
  };
  /** Members only: installed after the access gate, right after the channels composer. */
  readonly composer: Composer<BotContext>;
  /** Public callbacks from channel posts (reactions, hidden text, quizzes; Task 32). */
  readonly publicComposer: Composer<BotContext>;
  readonly renderHooks: PostRenderHooks;
  readonly registerRoutes: (server: FastifyInstance) => void;
  readonly menuSections: readonly MenuSection[];
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
}

/** Channel templates, default post options and post interactions. */
export function createTemplatesModule(deps: TemplatesModuleDeps): TemplatesModule {
  const logger = deps.logger.child({ module: "templates" });
  const interactions = createInteractionService({
    store: createInteractionStore(deps.db),
    i18n: deps.i18n,
    logger,
  });
  const templates = createTemplateService({
    store: createTemplateStore(deps.db),
    posts: deps.posts,
    extras: interactions.extras,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    getBotApi: deps.getBotApi,
    rateLimiter: deps.rateLimiter,
    i18n: deps.i18n,
    defaultLocale: deps.defaultLocale,
    logger,
    longFormat: {
      publicBaseUrl: deps.publicBaseUrl,
      mediaDir: deps.mediaDir,
      codec: deps.mediaPreviewCodec,
    },
  });
  deps.registerChannelCardSection({
    id: "templates",
    order: 20,
    labelKey: "templates-card-button",
    callbackData: (channelNo) => `tp|${channelNo}|r.v`,
    async visible(ctx, channelId) {
      if (!ctx.tenant) return false;
      return (await deps.channels.requirePermission(ctx.tenant, channelId, "manage_templates")).ok;
    },
  });
  const captionLimit = async (post: {
    channelId: string | null;
    kind: "regular" | "secret" | "ad";
    tenantId?: string;
  }): Promise<number> => {
    if (!post.channelId) return 1024;
    const tenant = {
      tenantId: post.tenantId ?? "",
      botId: "",
      actorTelegramId: 0,
      role: "owner" as const,
    };
    const template = await templates.getTemplate(
      tenant,
      post.channelId,
      post.kind === "secret" ? "regular" : post.kind,
    );
    return template.signature ? 1024 - template.signature.text.length - 2 : 1024;
  };
  const longFormats = createLongFormatService({
    posts: deps.posts,
    mediaQueue: deps.mediaQueue,
    integrationsQueue: deps.integrationsQueue,
    publicBaseUrl: deps.publicBaseUrl,
    richMessagesEnabled: deps.richMessagesEnabled,
    aiShortener: deps.aiShortener,
    i18n: deps.i18n,
    logger,
    captionLimit: (post) => captionLimit(post),
  });
  const watermarks = createWatermarkSettingsService({
    db: deps.db,
    channels: deps.channels,
    logger,
  });
  const composer = createTemplatesComposer({
    templates,
    watermarks,
    channels: deps.channels,
    posts: deps.posts,
    interactions,
    i18n: deps.i18n,
    logger,
  });
  composer.use(
    createLongFormatChooser({
      longFormats,
      aiShortener: deps.aiShortener,
      i18n: deps.i18n,
      logger,
    }),
  );
  const publicComposer = createPublicCallbacksComposer({
    posts: deps.posts,
    interactions,
    postLifecycleQueue: deps.postLifecycleQueue,
    logger,
  });
  const refreshStore: ReactionsRefreshStore = {
    async findKeyboard(postId) {
      const row = await postKeyboardRepository.find(deps.db, postId);
      return row
        ? {
            tenantId: row.tenantId,
            chatId: row.chatId,
            messageId: row.messageId,
            rows: row.rows,
          }
        : null;
    },
    findCounters: (postId) => postKeyboardRepository.findCounters(deps.db, postId),
    removeKeyboard: (postId) => postKeyboardRepository.remove(deps.db, postId),
  };
  const renderHooks: PostRenderHooks = {
    ...templates.renderHooks,
    issueActions: (input) => longFormats.issueActions(input),
    menuRows: (input) => interactions.menuRows(input),
    cardLines: (input) => interactions.cardLines(input),
  };
  logger.debug("templates module ready");
  return {
    async getReactionSummary(tenantId, postId) {
      const row = await reactionRepository.findCounters(deps.db, postId);
      if (!row || row.tenantId !== tenantId) return [];
      return row.emojis.map((label, index) => ({ label, count: row.counts[index] ?? 0 }));
    },
    services: { templates, interactions, watermarks },
    composer,
    publicComposer,
    renderHooks,
    registerRoutes: (server) =>
      registerMediaPreviewRoute(server, {
        codec: deps.mediaPreviewCodec,
        mediaDir: deps.mediaDir,
        logger,
      }),
    menuSections: [],
    jobs: [
      previewImageJob({
        posts: deps.posts,
        getBotApi: deps.getBotApi,
        directory: deps.tenantDirectory,
        i18n: deps.i18n,
        mediaDir: deps.mediaDir,
        apiRoot: deps.apiRoot,
        logger,
      }),
      aiShortenJob({
        posts: deps.posts,
        aiShortener: deps.aiShortener,
        getBotApi: deps.getBotApi,
        directory: deps.tenantDirectory,
        i18n: deps.i18n,
        captionLimit: (post) => captionLimit(post),
        logger,
      }),
      reactionsRefreshJob({
        store: refreshStore,
        getBotApi: deps.getBotApi,
        rateLimiter: deps.rateLimiter,
        logger,
      }),
    ],
    schedulers: [],
  };
}
