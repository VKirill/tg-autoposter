import { Composer } from "grammy";

import type { AppConfig } from "../../infrastructure/config/index.js";
import type { Database } from "../../infrastructure/db/index.js";
import type { I18n, Locale } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type { MediaFileLimits } from "../../infrastructure/media/index.js";
import type { BotRateLimiter, JobRegistration } from "../../infrastructure/queue/index.js";
import type { Queue } from "bullmq";
import type { InlineKeyboardButton } from "grammy/types";
import type { BotContext } from "../../infrastructure/telegram/index.js";
import type { BotApiProvider, ChannelsModule } from "../channels/index.js";
import type {
  PostMenuContribution,
  PostsModule,
  PublishContentTransformer,
  PublishGate,
} from "../posts/index.js";
import type { TemplatesModule } from "../templates/index.js";
import { registerMediaActions } from "./handlers/media-actions.js";
import { createSlideshowJob } from "./jobs/slideshow-job.js";
import { createWatermarkJob } from "./jobs/watermark-job.js";
import { createMediaPipelineService } from "./services/media-pipeline-service.js";
import { createSlideshowService } from "./services/slideshow-service.js";

export interface MediaModuleDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: Pick<AppConfig, "mediaDir">;
  readonly fileLimits: MediaFileLimits;
  readonly mediaQueue: Queue;
  readonly rateLimiter: BotRateLimiter;
  readonly getBotApi: BotApiProvider;
  readonly posts: PostsModule;
  readonly templates: TemplatesModule;
  readonly channels: ChannelsModule;
  readonly notifyUser: (n: {
    tenantId: string;
    botId: string;
    telegramUserId: number;
    key: string;
    params?: Record<string, string | number>;
    buttons?: InlineKeyboardButton[][];
  }) => Promise<void>;
  readonly i18n?: I18n;
  readonly getUserLocale?: (telegramUserId: number) => Promise<Locale>;
}

export interface MediaModule {
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly [];
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly [];
  readonly publishGate: PublishGate;
  readonly contentTransformer: PublishContentTransformer;
  readonly menuContribution: PostMenuContribution;
  readonly services: ReturnType<typeof createMediaPipelineService>;
  readonly slideshow: ReturnType<typeof createSlideshowService>;
}

export function createMediaModule(deps: MediaModuleDeps): MediaModule {
  const logger = deps.logger.child({ component: "media" });
  const composer = new Composer<BotContext>();
  const services = createMediaPipelineService({
    db: deps.db,
    logger,
    mediaQueue: deps.mediaQueue,
    posts: deps.posts,
    templates: deps.templates,
    channels: deps.channels,
  });
  const slideshow = createSlideshowService({
    db: deps.db,
    logger,
    mediaQueue: deps.mediaQueue,
    posts: deps.posts,
    channels: deps.channels,
  });
  registerMediaActions(composer, services, slideshow);
  const menuContribution: PostMenuContribution = {
    id: "media",
    order: 200,
    async buttons(view, actor, t) {
      const [watermarkRows, slideshowRows] = await Promise.all([
        services.menuContribution.buttons(view, actor, t),
        slideshow.menuButtons(view, actor, t),
      ]);
      return [...watermarkRows, ...slideshowRows];
    },
    async cardLines(view, actor, t) {
      return (await services.menuContribution.cardLines?.(view, actor, t)) ?? [];
    },
  };
  const jobs = [createWatermarkJob({ ...deps, logger }), createSlideshowJob({ ...deps, logger })];
  return {
    composer,
    menuSections: [],
    jobs,
    schedulers: [],
    publishGate: services.publishGate,
    contentTransformer: services.contentTransformer,
    menuContribution,
    services,
    slideshow,
  };
}

export type { MediaFileLimits } from "../../infrastructure/media/index.js";
