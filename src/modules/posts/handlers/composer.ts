import { createConversation } from "@grammyjs/conversations";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { I18n, Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotContext, BotConversationContext } from "../../../infrastructure/telegram/index.js";
import type { Clock, TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { AlbumBuffer } from "../services/album-buffer.js";
import type { CaptureFlow } from "../services/capture-flow.js";
import type { DraftService } from "../services/draft-service.js";
import type { NoteService } from "../services/note-service.js";
import type { PostQueryService } from "../services/post-query-service.js";
import type { LifecycleService } from "../services/lifecycle-service.js";
import type { PreviewService } from "../services/preview-service.js";
import type { RepeatService } from "../services/repeat-service.js";
import type { RenderHooksRef } from "../services/render-hooks.js";
import type { PublishHooks } from "../services/publish-hooks.js";
import type { BatchService } from "../services/batch-service.js";
import type { ScheduleService } from "../services/schedule-service.js";
import type { SlotService } from "../services/slot-service.js";
import { registerCapture } from "./capture.js";
import {
  DATETIME_CONVERSATION,
  SLOT_ADD_CONVERSATION,
  createDateTimeConversation,
  createSlotAddConversation,
} from "./conversations.js";
import {
  NOTE_RENAME_CONVERSATION,
  createNoteRenameConversation,
  registerNotesMenu,
} from "./notes-menu.js";
import {
  DURATION_CONVERSATION,
  createDurationConversation,
} from "./conversations/duration-input.js";
import { registerPostCard } from "./post-card.js";
import { registerPostMenu } from "./post-menu.js";
import {
  registerPostSettingsMenu,
  renderLifecycleOrigin,
  type SettingsRows,
} from "./post-settings-menu.js";
import { registerReminderCallbacks } from "./reminder-callbacks.js";
import { REPEAT_CONVERSATION, createRepeatConversation } from "./conversations/repeat-input.js";
import { registerRepeatMenu, renderRepeatMenuForPost, repeatSettingsRow } from "./repeat-menu.js";
import { batchResultText, registerBatchMenu, renderBatchPage } from "./batch-menu.js";
import {
  BATCH_SHIFT_CONVERSATION,
  createBatchShiftConversation,
} from "./conversations/batch-shift-input.js";
import { registerScheduleList } from "./schedule-list.js";
import { registerSchedulePicker, renderScheduleConversationOrigin } from "./schedule-picker.js";
import { registerSlotsMenu, renderSlotsChannel } from "./slots-menu.js";

export interface PostHandlerDeps {
  readonly drafts: DraftService;
  readonly flow: CaptureFlow;
  readonly albums: AlbumBuffer;
  readonly preview: PreviewService;
  readonly schedule: ScheduleService;
  readonly slots: SlotService;
  readonly queries: PostQueryService;
  readonly notes: NoteService;
  readonly lifecycle: LifecycleService;
  readonly repeat: RepeatService;
  readonly batch: BatchService;
  readonly redis: Redis;
  /** Rows later tasks add to the post settings menu. */
  readonly extraSettingsRows?: readonly SettingsRows[];
  readonly channels: ChannelsApi;
  readonly i18n: I18n;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Template hooks: extra post card lines (Task 31). */
  readonly hooks?: RenderHooksRef;
  /** Media/analytics additions to post menus and cards (Task 36). */
  readonly publishHooks?: PublishHooks;
  /** Opens the tenant main menu; wired by the composition root. */
  readonly openMainMenu?: (ctx: BotContext) => Promise<void>;
  /** `🗓 /postN scheduled for …` for a scheduled post. */
  scheduledText(
    locale: Locale,
    post: { number: number; publishAt: Date | null; channelId: string | null },
    tenant: TenantContext,
  ): Promise<string>;
}

/** Posts handlers; the pipeline installs this composer last, capture is its last handler. */
export function createPostsComposer(deps: PostHandlerDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  const settingsDeps = {
    ...deps,
    extraSettingsRows: [repeatSettingsRow, ...(deps.extraSettingsRows ?? [])],
  };
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createDateTimeConversation({
        ...deps,
        renderScheduleOrigin: (ctx, tenant, arg) =>
          renderScheduleConversationOrigin(ctx, deps, tenant, arg.postId, arg.origin),
      }),
      DATETIME_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createSlotAddConversation({
        ...deps,
        renderSlotsOrigin: (ctx, tenant, channelNo) =>
          renderSlotsChannel(ctx, deps, tenant, channelNo),
      }),
      SLOT_ADD_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createNoteRenameConversation({ i18n: deps.i18n, notes: deps.notes, queries: deps.queries }),
      NOTE_RENAME_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createDurationConversation({
        i18n: deps.i18n,
        lifecycle: deps.lifecycle,
        logger: deps.logger,
        renderOrigin: (ctx, tenant, postNumber, origin) =>
          renderLifecycleOrigin(ctx, settingsDeps, tenant, postNumber, origin),
      }),
      DURATION_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createRepeatConversation({
        i18n: deps.i18n,
        repeat: deps.repeat,
        clock: deps.clock,
        logger: deps.logger,
        renderOrigin: (ctx, tenant, postNumber) =>
          renderRepeatMenuForPost(ctx, deps, tenant, postNumber),
      }),
      REPEAT_CONVERSATION,
    ),
  );
  registerSlotsMenu(composer, deps);
  registerPostSettingsMenu(composer, settingsDeps);
  registerRepeatMenu(composer, deps);
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createBatchShiftConversation({
        i18n: deps.i18n,
        batch: deps.batch,
        redis: deps.redis,
        logger: deps.logger,
        resultText: batchResultText,
        renderOrigin: (ctx, tenant, channelNo) => renderBatchPage(ctx, deps, tenant, channelNo, 0),
      }),
      BATCH_SHIFT_CONVERSATION,
    ),
  );
  registerBatchMenu(composer, deps);
  registerReminderCallbacks(composer, deps);
  registerScheduleList(composer, deps);
  registerNotesMenu(composer, deps);
  // `p|<n>|…` callbacks: the draft menu, then scheduling, then the card (each passes unknown args on).
  registerPostMenu(composer, deps);
  registerSchedulePicker(composer, deps);
  registerPostCard(composer, deps);
  registerCapture(composer, deps);
  return composer;
}
