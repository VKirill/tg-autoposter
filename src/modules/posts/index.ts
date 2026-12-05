import { createHash } from "node:crypto";

import { and, count, eq, gte, lt, min } from "drizzle-orm";
import type { Queue } from "bullmq";
import type { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { Database } from "../../infrastructure/db/index.js";
import type { I18n } from "../../infrastructure/i18n/index.js";
import type { Logger } from "../../infrastructure/logger/index.js";
import { jobIdFor } from "../../infrastructure/queue/index.js";
import type {
  BotRateLimiter,
  JobRegistration,
  SchedulerRegistration,
} from "../../infrastructure/queue/index.js";
import type { BotContext, MenuSection } from "../../infrastructure/telegram/index.js";
import {
  DomainError,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../shared/index.js";
import type { BotApiProvider, ChannelsApi, TenantDirectory } from "../channels/index.js";
import { createPostsComposer } from "./handlers/composer.js";
import { formatWhen } from "./handlers/format.js";
import { buildDraftKeyboard } from "./handlers/post-menu.js";
import { renderPostCard } from "./handlers/post-card.js";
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
import { noteRepository } from "./repositories/note-repository.js";
import { postEventRepository } from "./repositories/post-event-repository.js";
import { postRepository } from "./repositories/post-repository.js";
import { posts as postsTable, type PostRow } from "./schema.js";
import { createBatchService } from "./services/batch-service.js";
import {
  createRepeatService,
  REPEAT_RUN_JOB,
  type RepeatService,
} from "./services/repeat-service.js";
import { createLifecycleService, type LifecycleService } from "./services/lifecycle-service.js";
import { createPostNotifier, messageLink } from "./services/post-notifier.js";
import { createPreviewService } from "./services/preview-service.js";
import { createPostEditingApi, type PostEditingApi } from "./services/post-editing-api.js";
import { createPostKindService, type PostKindService } from "./services/post-kind-service.js";
import { postErrors } from "./services/post-errors.js";
import { createScheduleService, type ScheduleService } from "./services/schedule-service.js";
import { createScheduleEvents, type ScheduleChangedListener } from "./services/schedule-events.js";
import { createSlotService } from "./services/slot-service.js";
import { createRenderHooksRef, type PostRenderHooks } from "./services/render-hooks.js";
import {
  createPublishHooks,
  postViewOf,
  type PostMenuContribution,
  type PostPublishedListener,
  type PostView,
  type PublishContentTransformer,
  type PublishGate,
} from "./services/publish-hooks.js";
import {
  buildFromMessage,
  hasBlockingIssues,
  toSendPlan,
  validate,
} from "./models/post-content.js";
import { parseDateTime } from "./models/datetime-parser.js";
import { executeSendPlan } from "./services/telegram-sender.js";
import type { MediaItem, PostContentJson } from "./models/post-content-json.js";
import type { PostOptions } from "./models/post-options.js";
import { POST_STATUSES, type PostKind, type PostStatus } from "./models/post-status.js";

export type {
  MediaItem,
  PostContentJson,
  ContentEntity,
  UrlButton,
  PostContentMeta,
} from "./models/post-content-json.js";
export type { ContentIssue, ContentIssueCode } from "./models/post-content.js";
export { parseLimitedHtml, toLimitedHtml, type TextEntity } from "./models/html-entities.js";
export { mergeDefaults, type PostOptions } from "./models/post-options.js";
export type { PostKind } from "./models/post-status.js";
export {
  identityRenderHooks,
  type AfterPublishInput,
  type PostRenderHooks,
  type PostRenderInput,
  type RenderedPost,
  type RenderWarning,
} from "./services/render-hooks.js";
export type { PostStatus } from "./models/post-status.js";
export type {
  PostMenuContribution,
  PostPublishedEvent,
  PostPublishedListener,
  PostView,
  PublishContentTransformer,
  PublishGate,
  PublishGateInput,
  PublishGateResult,
  PublishPhase,
  Translate,
} from "./services/publish-hooks.js";
export { ALBUM_FLUSH_JOB, type AlbumFlushJobData } from "./services/album-buffer.js";
export { noopFollowUps, type PostFollowUps } from "./services/follow-ups.js";
export {
  DELETE_PRESETS_MINUTES,
  DELETE_WINDOW_MINUTES,
  PIN_PRESETS_MINUTES,
  formatPresetDurationKey,
  type LifecycleOptions,
  type LifecyclePlan,
} from "./models/post-lifecycle.js";
export type { RepeatRule } from "./models/repeat-rule.js";
export { PUBLISH_JOB, type PublishJobData } from "./services/schedule-service.js";
export type { NoteRow, PostRow } from "./schema.js";
export type { ImportedNoteInput } from "./services/draft-service.js";
export type { FeedPost, PostSummary } from "./services/post-query-service.js";
export type { EditablePost } from "./services/post-editing-api.js";
export type { ScheduleChangedEvent, ScheduleChangedListener } from "./services/schedule-events.js";

/** Public posts API used by later modules (lifecycle, templates, integrations). */
export interface PostsApi {
  readonly createDraft: DraftService["createDraft"];
  readonly createImportedNotes: DraftService["createImportedNotes"];
  readonly loadPost: DraftService["loadPost"];
  readonly loadPostByNumber: DraftService["loadPostByNumber"];
  readonly scheduleAt: ScheduleService["scheduleAt"];
  readonly publishNow: ScheduleService["publishNow"];
  readonly cancel: ScheduleService["cancel"];
  readonly updateLifecycleOptions: LifecycleService["updateLifecycleOptions"];
  readonly setRepeat: RepeatService["setRepeat"];
  readonly setPostKind: PostKindService["setPostKind"];
  readonly getPostByNumber: DraftService["loadPostByNumber"];
  readonly getPostSummary: PostQueryService["getPostSummary"];
  readonly listPostsInRange: PostQueryService["listPostsInRange"];
  readonly listScheduleForFeed: PostQueryService["listScheduleForFeed"];
  readonly getPostContent: PostQueryService["getPostContent"];
  /** Public `t.me` link of a channel message; `null` for basic groups. */
  readonly messageLink: typeof messageLink;
  /** Plain texts of the newest published posts in a channel, for AI style examples. */
  readonly listRecentPublishedTexts: PostQueryService["listRecentPublishedTexts"];
  /** Original message ids already imported from one external chat. */
  readonly findImportedOriginalIds: PostQueryService["findImportedOriginalIds"];
  /** Creates a draft in a chosen channel from machine-generated content. */
  readonly createDraftFromContent: DraftService["createDraftFromContent"];
  /** Telegram limits of content (templates re-check after adding a signature). */
  readonly validateContent: typeof validate;
  /** One Telegram message → structured content (audience welcomes reuse the same model). */
  readonly buildContentFromMessage: typeof buildFromMessage;
  /** Structured content → the exact Bot API send steps. */
  readonly contentToSendPlan: typeof toSendPlan;
  /** Runs a send plan through a bot `Api` and returns the sent message ids. */
  readonly executeSendPlan: typeof executeSendPlan;
  /** Free-text date and time parser used by scheduling flows. */
  readonly parseDateTime: typeof parseDateTime;
  /** A post by its per-tenant number, without permission checks. */
  readonly findPostByNumber: (tenantId: string, postNumber: number) => Promise<PostLookup | null>;
  /** System/job access to the full post view (status, message ids, content), tenant-scoped. */
  readonly getPostView: (tenantId: string, postId: string) => Promise<PostView | null>;
  /** The post by number when the acting user may edit it (Task 32). */
  readonly getPostForEdit: PostEditingApi["getPostForEdit"];
  /** Sends the draft preview and menu to the acting user again (Task 32). */
  readonly refreshPreview: PostEditingApi["refreshPreview"];
  /** Replaces text/media of a draft or the text of a published post (Task 33). */
  readonly replaceContent: DraftService["replaceContent"];
  /** Enters the normal content-edit flow for the acting user (Task 33). */
  readonly startContentEdit: PostEditingApi["startContentEdit"];
  /** Clears waiting edit/note capture modes of one user; true when anything was cleared. */
  readonly clearCaptureInput: (botId: string, userId: number) => Promise<boolean>;
  /** Stores the selected long-post format in `post.options` (Task 33). */
  readonly setLongFormat: (
    tenant: TenantContext,
    postId: string,
    format: "none" | "link_preview" | "rich",
  ) => Promise<Result<void, DomainError>>;
  /** System/job access by post id; no user permissions, still inside the posts boundary. */
  readonly getPostForSystem: (postId: string) => Promise<SystemPostView | null>;
}

export interface PostLookup {
  readonly id: string;
  readonly channelId: string | null;
  readonly kind: PostKind;
  readonly status: PostStatus;
  readonly messageIds: readonly number[];
  readonly editorTelegramUserId: number;
  readonly noteId: string | null;
  readonly chatId: number | null;
  readonly longFormat: "none" | "link_preview" | "rich";
}

/** Everything a system job needs to act on a post without knowing its tenant first. */
export interface SystemPostView {
  readonly id: string;
  readonly tenantId: string;
  readonly number: number;
  readonly channelId: string | null;
  readonly kind: PostKind;
  readonly status: PostStatus;
  readonly options: PostOptions;
  readonly editorTelegramUserId: number;
  readonly content: PostContentJson | null;
  readonly botId: string | null;
  readonly chatId: number | null;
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
  /** Opens the tenant main menu; wired by the composition root. */
  readonly openMainMenu?: (ctx: BotContext) => Promise<void>;
  readonly clock?: Clock;
}

export interface PostsInstanceQueries {
  countScheduled(): Promise<number>;
  countPublishedBetween(from: Date, to: Date): Promise<number>;
  findOverdueScheduled(cutoff: Date): Promise<{ count: number; oldestPublishAt: Date | null }>;
}

export interface PostsModule {
  readonly api: PostsApi;
  /** Instance-wide reads for the admin module. */
  readonly instanceQueries: PostsInstanceQueries;
  /** The templates module renders posts through these hooks (Task 31). */
  registerRenderHooks(hooks: PostRenderHooks): void;
  registerPublishGate(gate: PublishGate): void;
  registerContentTransformer(transformer: PublishContentTransformer): void;
  registerPostMenuContribution(contribution: PostMenuContribution): void;
  /** Post-publish observers (Task 41); called isolated after the publish transaction. */
  registerPublishedListener(listener: PostPublishedListener): void;
  /** Committed schedule changes (status, time, kind or channel); returns unsubscribe. */
  onScheduleChanged(listener: ScheduleChangedListener): () => void;
  /** Re-renders the standard post card for extension modules that update post state. */
  renderPostCard(ctx: BotContext, tenant: TenantContext, postNumber: number): Promise<void>;
  /** System access to a post with its content and channel bot, tenant-scoped. */
  getPostView(tenantId: string, postId: string): Promise<PostView | null>;
  /** Replaces media of a draft or scheduled post when its media key is unchanged (Task 37). */
  replaceDraftMedia(
    ctx: TenantContext,
    postId: string,
    media: readonly MediaItem[],
    expectedMediaKey: string,
  ): Promise<Result<void, DomainError>>;
  /** Promotes a due delayed publish job; never publishes before `publish_at`. */
  wakePublish(tenantId: string, postId: string): Promise<void>;
  readonly composer: Composer<BotContext>;
  readonly menuSections: readonly MenuSection[];
  readonly jobs: readonly JobRegistration[];
  readonly schedulers: readonly SchedulerRegistration[];
}

/** Drafts, scheduling and publishing of posts. */
export function createPostsModule(deps: PostsModuleDeps): PostsModule {
  const logger = deps.logger.child({ module: "posts" });
  const hooks = createRenderHooksRef();
  const publishHooks = createPublishHooks();
  const scheduleEvents = createScheduleEvents(logger);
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
    hooks,
  });
  const preview = createPreviewService({
    i18n: deps.i18n,
    logger,
    buildKeyboard: buildDraftKeyboard,
    hooks,
  });
  const flow = createCaptureFlow({ redis: deps.redis, i18n: deps.i18n, drafts, preview, logger });
  const editing = createPostEditingApi({
    drafts,
    preview,
    getBotApi: deps.getBotApi,
    directory: deps.tenantDirectory,
    validate,
    setEditMode: flow.setEditMode,
    logger,
  });
  const albums = createAlbumBuffer({
    redis: deps.redis,
    queue: deps.queues.postLifecycle,
    logger,
  });
  const clock = deps.clock ?? systemClock;

  async function viewForPost(post: PostRow): Promise<PostView | null> {
    if (!post.noteId) return null;
    const [note, channel] = await Promise.all([
      noteRepository.findNoteById(deps.db, post.tenantId, post.noteId),
      post.channelId ? deps.channels.getChannel({ tenantId: post.tenantId }, post.channelId) : null,
    ]);
    if (!note) return null;
    return postViewOf({ ...post, noteId: post.noteId }, note.content, channel?.botId ?? "");
  }

  async function getPostView(tenantId: string, postId: string): Promise<PostView | null> {
    const post = await postRepository.findPostById(deps.db, tenantId, postId);
    return post ? viewForPost(post) : null;
  }

  async function loadPostView(postId: string): Promise<PostView | null> {
    const post = await postRepository.findPostByIdForJob(deps.db, postId);
    return post ? viewForPost(post) : null;
  }

  function mediaKeyOf(media: readonly MediaItem[]): string {
    return createHash("sha256")
      .update(media.map((item) => item.fileUniqueId).join(","))
      .digest("hex")
      .slice(0, 16);
  }

  async function replaceDraftMedia(
    ctx: TenantContext,
    postId: string,
    media: readonly MediaItem[],
    expectedMediaKey: string,
  ): Promise<Result<void, DomainError>> {
    const post = await postRepository.findPostById(deps.db, ctx.tenantId, postId);
    if (!post) return err(postErrors.notFound());
    if (post.status !== "draft" && post.status !== "scheduled") {
      return err(postErrors.wrongStatus({ status: post.status }));
    }
    if (!(await drafts.canEdit(ctx, post))) return err(postErrors.forbidden());
    if (!post.noteId) return err(postErrors.notFound());
    const note = await noteRepository.findNoteById(deps.db, ctx.tenantId, post.noteId);
    if (!note) return err(postErrors.notFound());
    if (mediaKeyOf(note.content.media) !== expectedMediaKey) {
      return err(new DomainError("post_media_changed", "posts-error-media-changed"));
    }
    const content: PostContentJson = { ...note.content, media: [...media] };
    const issues = validate(content, { longFormat: post.options.longFormat ?? "none" });
    if (hasBlockingIssues(issues)) return err(postErrors.contentInvalid());

    await deps.db.transaction(async (tx) => {
      const users = await noteRepository.countPostsUsingNote(tx, ctx.tenantId, note.id, [
        ...POST_STATUSES,
      ]);
      if (users > 1) {
        const number = await deps.tenantDirectory.nextTenantNumber(tx, ctx.tenantId, "note");
        const copy = await noteRepository.insertNote(tx, {
          tenantId: ctx.tenantId,
          number,
          kind: "draft",
          title: note.title,
          content,
          source: note.source,
          createdBy: ctx.actorTelegramId,
        });
        await postRepository.updatePost(tx, ctx.tenantId, postId, { noteId: copy.id });
      } else {
        await noteRepository.updateNoteContent(tx, ctx.tenantId, note.id, content);
      }
      await postEventRepository.insertEvent(tx, {
        postId,
        tenantId: ctx.tenantId,
        type: "content_edited",
        actor: ctx.actorTelegramId,
      });
    });
    logger.info(
      { tenantId: ctx.tenantId, botId: ctx.botId, postId, mediaCount: media.length },
      "post media replaced",
    );
    return ok(undefined);
  }

  async function wakePublish(tenantId: string, postId: string): Promise<void> {
    const post = await postRepository.findPostById(deps.db, tenantId, postId);
    if (!post || post.status !== "scheduled" || !post.publishAt) return;
    if (post.publishAt.getTime() > clock.nowMs()) return;
    const jobId = jobIdFor("publish", postId);
    const job = await deps.queues.publish.getJob(jobId);
    if (!job || (await job.getState()) !== "delayed") return;
    try {
      await job.promote();
      logger.info({ tenantId, postId, jobId }, "publish job promoted");
    } catch (error) {
      logger.warn({ err: error, tenantId, postId, jobId }, "publish job promotion failed");
    }
  }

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
    scheduleEvents,
  });
  const lifecycle = createLifecycleService({
    db: deps.db,
    store: lifecycleStore,
    queue: deps.queues.postLifecycle,
    channels: deps.channels,
    clock,
    logger,
    repeat,
    scheduleEvents,
  });
  const postKinds = createPostKindService({
    db: deps.db,
    channels: deps.channels,
    logger,
    hooks,
    syncFollowUps: (post) => lifecycle.syncFollowUps(post),
    scheduleEvents,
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
    hooks,
    publishHooks,
    scheduleEvents,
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
    scheduleEvents,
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
    ...(deps.openMainMenu ? { openMainMenu: deps.openMainMenu } : {}),
    i18n: deps.i18n,
    clock,
    logger,
    hooks,
    publishHooks,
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
      hooks,
      publishHooks,
      loadPostView,
      scheduleEvents,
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
    scheduleEvents,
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
  const instanceQueries: PostsInstanceQueries = {
    async countScheduled() {
      const [row] = await deps.db
        .select({ count: count() })
        .from(postsTable)
        .where(eq(postsTable.status, "scheduled"));
      return row?.count ?? 0;
    },
    async countPublishedBetween(from, to) {
      const [row] = await deps.db
        .select({ count: count() })
        .from(postsTable)
        .where(
          and(
            eq(postsTable.status, "published"),
            gte(postsTable.publishedAt, from),
            lt(postsTable.publishedAt, to),
          ),
        );
      return row?.count ?? 0;
    },
    async findOverdueScheduled(cutoff) {
      const [row] = await deps.db
        .select({ count: count(), oldestPublishAt: min(postsTable.publishAt) })
        .from(postsTable)
        .where(and(eq(postsTable.status, "scheduled"), lt(postsTable.publishAt, cutoff)));
      return { count: row?.count ?? 0, oldestPublishAt: row?.oldestPublishAt ?? null };
    },
  };

  return {
    instanceQueries,
    api: {
      createDraft: drafts.createDraft,
      createImportedNotes: drafts.createImportedNotes,
      loadPost: drafts.loadPost,
      loadPostByNumber: drafts.loadPostByNumber,
      scheduleAt: schedule.scheduleAt,
      publishNow: schedule.publishNow,
      cancel: schedule.cancel,
      updateLifecycleOptions: lifecycle.updateLifecycleOptions,
      setRepeat: repeat.setRepeat,
      setPostKind: postKinds.setPostKind,
      getPostByNumber: drafts.loadPostByNumber,
      getPostSummary: queries.getPostSummary,
      listPostsInRange: queries.listPostsInRange,
      listScheduleForFeed: queries.listScheduleForFeed,
      getPostContent: queries.getPostContent,
      messageLink,
      listRecentPublishedTexts: queries.listRecentPublishedTexts,
      findImportedOriginalIds: queries.findImportedOriginalIds,
      createDraftFromContent: drafts.createDraftFromContent,
      validateContent: validate,
      buildContentFromMessage: buildFromMessage,
      contentToSendPlan: toSendPlan,
      executeSendPlan,
      parseDateTime,
      getPostForEdit: editing.getPostForEdit,
      refreshPreview: editing.refreshPreview,
      replaceContent: drafts.replaceContent,
      startContentEdit: editing.startContentEdit,
      clearCaptureInput: flow.clear,
      async setLongFormat(tenant, postId, format) {
        const post = await postRepository.findPostById(deps.db, tenant.tenantId, postId);
        if (!post) return err(postErrors.notFound());
        if (tenant.actorTelegramId !== 0 && !(await drafts.canEdit(tenant, post))) {
          return err(postErrors.forbidden());
        }
        const updated = await postRepository.updatePost(deps.db, tenant.tenantId, postId, {
          options: { ...post.options, longFormat: format },
        });
        if (!updated) return err(postErrors.notFound());
        logger.info(
          { tenantId: tenant.tenantId, botId: tenant.botId, postId, format },
          "long format chosen",
        );
        return ok(undefined);
      },
      async getPostForSystem(postId) {
        const post = await postRepository.findPostByIdForJob(deps.db, postId);
        if (!post) return null;
        const [note, channel] = await Promise.all([
          post.noteId ? noteRepository.findNoteById(deps.db, post.tenantId, post.noteId) : null,
          post.channelId
            ? deps.channels.getChannel({ tenantId: post.tenantId }, post.channelId)
            : null,
        ]);
        return {
          id: post.id,
          tenantId: post.tenantId,
          number: post.number,
          channelId: post.channelId,
          kind: post.kind,
          status: post.status,
          options: post.options,
          editorTelegramUserId: post.editorTelegramUserId,
          content: note?.content ?? null,
          botId: channel?.botId ?? null,
          chatId: channel?.telegramChatId ?? null,
        };
      },
      getPostView,
      async findPostByNumber(tenantId, postNumber) {
        const row = await postRepository.findPostByNumber(deps.db, tenantId, postNumber);
        if (!row) return null;
        const channel = row.channelId
          ? await deps.channels.getChannel({ tenantId }, row.channelId)
          : null;
        return {
          id: row.id,
          channelId: row.channelId,
          kind: row.kind,
          status: row.status,
          messageIds: row.messageIds,
          editorTelegramUserId: row.editorTelegramUserId,
          noteId: row.noteId,
          chatId: channel?.telegramChatId ?? null,
          longFormat: row.options.longFormat ?? "none",
        };
      },
    },
    registerRenderHooks(next) {
      hooks.current = next;
      logger.info("render hooks registered");
    },
    registerPublishGate: publishHooks.registerPublishGate,
    registerContentTransformer: publishHooks.registerContentTransformer,
    registerPostMenuContribution: publishHooks.registerPostMenuContribution,
    registerPublishedListener: publishHooks.registerPublishedListener,
    onScheduleChanged: scheduleEvents.onScheduleChanged,
    renderPostCard: (ctx, tenant, postNumber) =>
      renderPostCard(ctx, { queries, hooks, publishHooks }, tenant, postNumber),
    getPostView,
    replaceDraftMedia,
    wakePublish,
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
