import type { Queue } from "bullmq";
import type { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import type {
  BotRateLimiter,
  JobRegistration,
  SchedulerRegistration,
} from "../../infrastructure/queue/index.js";
import type { BotContext, MenuSection } from "../../infrastructure/telegram/index.js";
import { systemClock, type Clock } from "../../shared/index.js";
import type { BotApiProvider, ChannelsApi, TenantDirectory } from "../channels/index.js";
import { createPostsComposer } from "./handlers/composer.js";
import { formatWhen } from "./handlers/format.js";
import { buildDraftKeyboard } from "./handlers/post-menu.js";
import { createAlbumFlushJob } from "./jobs/album-flush-job.js";
import { createLifecycleJobHandlers, LIFECYCLE_JOBS } from "./jobs/lifecycle-jobs.js";
import { publishJobRegistration } from "./jobs/publish-job.js";
import { createAlbumBuffer } from "./services/album-buffer.js";
import { createCaptureFlow } from "./services/capture-flow.js";
import { createDraftService, type DraftService } from "./services/draft-service.js";
import { createEditService } from "./services/edit-service.js";
import { createNoteService } from "./services/note-service.js";
import { createPostQueryService, type PostQueryService } from "./services/post-query-service.js";
import type { PostFollowUps } from "./services/follow-ups.js";
import { createLifecycleStore } from "./repositories/lifecycle-store.js";
import { createRepeatStore } from "./repositories/repeat-store.js";
import { postEventRepository } from "./repositories/post-event-repository.js";
import { postRepository } from "./repositories/post-repository.js";
import { createBatchService } from "./services/batch-service.js";
import {
  createRepeatService,
  REPEAT_RUN_JOB,
  type RepeatService,
} from "./services/repeat-service.js";
import { createLifecycleService, type LifecycleService } from "./services/lifecycle-service.js";
import { createPostNotifier } from "./services/post-notifier.js";
import { createPreviewService } from "./services/preview-service.js";
import { createScheduleService, type ScheduleService } from "./services/schedule-service.js";
import { createSlotService } from "./services/slot-service.js";

export type { PostContentJson } from "./models/post-content-json.js";
export type { PostStatus } from "./models/post-status.js";
export { ALBUM_FLUSH_JOB, type AlbumFlushJobData } from "./services/album-buffer.js";
export { noopFollowUps, type PostFollowUps } from "./services/follow-ups.js";
export type { LifecycleOptions, LifecyclePlan } from "./models/post-lifecycle.js";
export type { RepeatRule } from "./models/repeat-rule.js";
export { PUBLISH_JOB, type PublishJobData } from "./services/schedule-service.js";
export type { NoteRow, PostRow } from "./schema.js";
export type { PostSummary } from "./services/post-query-service.js";

/** Public posts API used by later modules (lifecycle, templates, integrations). */
export interface PostsApi {
  readonly createDraft: DraftService["createDraft"];
  readonly loadPost: DraftService["loadPost"];
  readonly loadPostByNumber: DraftService["loadPostByNumber"];
  readonly scheduleAt: ScheduleService["scheduleAt"];
  readonly publishNow: ScheduleService["publishNow"];
  readonly cancel: ScheduleService["cancel"];
  readonly updateLifecycleOptions: LifecycleService["updateLifecycleOptions"];
  readonly setRepeat: RepeatService["setRepeat"];
  readonly getPostByNumber: DraftService["loadPostByNumber"];
  readonly getPostSummary: PostQueryService["getPostSummary"];
  readonly listPostsInRange: PostQueryService["listPostsInRange"];
  readonly getPostContent: PostQueryService["getPostContent"];
}

export interface PostsModuleDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly logger: Logger;
  readonly i18n: I18n;
  readonly queues: { readonly publish: Queue; readonly postLifecycle: Queue };
  readonly channels: ChannelsApi;
  readonly tenantDirectory: TenantDirectory;
  readonly getBotApi: BotApiProvider;
  readonly rateLimiter: BotRateLimiter;
  /** Pin/unpin/auto-delete hooks; defaults to the lifecycle service. */
  readonly followUps?: PostFollowUps;
  readonly clock?: Clock;
}

export interface PostsModule {
  readonly api: PostsApi;
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly MenuSection[];
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
}

/** Drafts, scheduling and publishing of posts. */
export function createPostsModule(deps: PostsModuleDeps): PostsModule {
  const logger = deps.logger.child({ module: "posts" });
  const editor = createEditService({
    db: deps.db,
    channels: deps.channels,
    getBotApi: deps.getBotApi,
    logger,
  });
  const drafts = createDraftService({
    db: deps.db,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    logger,
    editPublished: editor.editPublished,
  });
  const preview = createPreviewService({
    i18n: deps.i18n,
    logger,
    buildKeyboard: buildDraftKeyboard,
  });
  const flow = createCaptureFlow({ redis: deps.redis, i18n: deps.i18n, drafts, preview, logger });
  const albums = createAlbumBuffer({
    redis: deps.redis,
    queue: deps.queues.postLifecycle,
    logger,
  });
  const clock = deps.clock ?? systemClock;
  const notifier = createPostNotifier({
    i18n: deps.i18n,
    directory: deps.tenantDirectory,
    getBotApi: deps.getBotApi,
    logger,
  });
  const lifecycleStore = createLifecycleStore(deps.db);
  const repeat = createRepeatService({
    store: createRepeatStore(deps.db, deps.tenantDirectory),
    queue: deps.queues.postLifecycle,
    publishQueue: deps.queues.publish,
    channels: deps.channels,
    clock,
    logger,
  });
  const lifecycle = createLifecycleService({
    db: deps.db,
    store: lifecycleStore,
    queue: deps.queues.postLifecycle,
    channels: deps.channels,
    clock,
    logger,
    repeat,
  });
  const followUps = deps.followUps ?? lifecycle;
  const schedule = createScheduleService({
    db: deps.db,
    channels: deps.channels,
    publishQueue: deps.queues.publish,
    followUps,
    repeat,
    canEdit: drafts.canEdit,
    logger,
    clock,
  });
  const slots = createSlotService({ db: deps.db, channels: deps.channels, logger });
  const queries = createPostQueryService({
    db: deps.db,
    channels: deps.channels,
    directory: deps.tenantDirectory,
    logger,
    clock,
  });
  const notes = createNoteService({ db: deps.db, channels: deps.channels, drafts, logger });
  const batch = createBatchService({
    findPost: (tenant, postNumber) =>
      postRepository.findPostByNumber(deps.db, tenant.tenantId, postNumber),
    recordEvent: (post, type, actor) =>
      postEventRepository.insertEvent(deps.db, {
        postId: post.id,
        tenantId: post.tenantId,
        type,
        actor,
      }),
    schedule,
    lifecycle,
    channels: deps.channels,
    clock,
    logger,
  });
  const composer = createPostsComposer({
    drafts,
    flow,
    albums,
    preview,
    schedule,
    slots,
    queries,
    notes,
    lifecycle,
    repeat,
    batch,
    redis: deps.redis,
    channels: deps.channels,
    i18n: deps.i18n,
    clock,
    logger,
    async scheduledText(locale, post, tenant) {
      const channel = post.channelId
        ? await deps.channels.getChannel(tenant, post.channelId)
        : null;
      const timezone = channel?.timezone ?? "UTC";
      return deps.i18n.t(locale, "posts-scheduled", {
        number: post.number,
        when: post.publishAt ? formatWhen(post.publishAt, locale, timezone) : "—",
        channel: channel?.title ?? "",
      });
    },
  });
  const jobs: JobRegistration[] = [
    createAlbumFlushJob({
      buffer: albums,
      flow,
      drafts,
      getBotApi: deps.getBotApi,
      directory: deps.tenantDirectory,
      i18n: deps.i18n,
      logger,
    }),
    publishJobRegistration({
      db: deps.db,
      channels: deps.channels,
      getBotApi: deps.getBotApi,
      rateLimiter: deps.rateLimiter,
      notifier,
      followUps,
      logger,
      clock,
    }),
  ];
  const lifecycleHandlers = createLifecycleJobHandlers({
    store: lifecycleStore,
    queue: deps.queues.postLifecycle,
    channels: deps.channels,
    getBotApi: deps.getBotApi,
    rateLimiter: deps.rateLimiter,
    notifier,
    clock,
    logger,
  });
  for (const name of LIFECYCLE_JOBS) {
    jobs.push({ queue: "post-lifecycle", name, handle: lifecycleHandlers[name] });
  }
  jobs.push({
    queue: "post-lifecycle",
    name: REPEAT_RUN_JOB,
    handle: (job) => repeat.runRepeat(job),
  });

  const visible = (ctx: BotContext) => ctx.tenant !== undefined;
  logger.debug("posts module ready");
  return {
    api: {
      createDraft: drafts.createDraft,
      loadPost: drafts.loadPost,
      loadPostByNumber: drafts.loadPostByNumber,
      scheduleAt: schedule.scheduleAt,
      publishNow: schedule.publishNow,
      cancel: schedule.cancel,
      updateLifecycleOptions: lifecycle.updateLifecycleOptions,
      setRepeat: repeat.setRepeat,
      getPostByNumber: drafts.loadPostByNumber,
      getPostSummary: queries.getPostSummary,
      listPostsInRange: queries.listPostsInRange,
      getPostContent: queries.getPostContent,
    },
    composer,
    menuSections: [
      { id: "new-post", order: 10, labelKey: "posts-menu-new", callback: "p|0|new", visible },
      { id: "schedule", order: 11, labelKey: "posts-menu-schedule", callback: "sc|0|0", visible },
      { id: "notes", order: 12, labelKey: "posts-menu-notes", callback: "n|0|l.all.0", visible },
      {
        id: "slots",
        order: 13,
        labelKey: "posts-slots-menu-label",
        callback: "sl|0|list",
        visible,
      },
    ],
    jobs,
    schedulers: [],
  };
}
