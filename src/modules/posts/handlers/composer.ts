import { createConversation } from "@grammyjs/conversations";
import { Composer } from "grammy";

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
import type { PreviewService } from "../services/preview-service.js";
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
import { registerPostCard } from "./post-card.js";
import { registerPostMenu } from "./post-menu.js";
import { registerScheduleList } from "./schedule-list.js";
import { registerSchedulePicker } from "./schedule-picker.js";
import { registerSlotsMenu } from "./slots-menu.js";

export interface PostHandlerDeps {
  readonly drafts: DraftService;
  readonly flow: CaptureFlow;
  readonly albums: AlbumBuffer;
  readonly preview: PreviewService;
  readonly schedule: ScheduleService;
  readonly slots: SlotService;
  readonly queries: PostQueryService;
  readonly notes: NoteService;
  readonly channels: ChannelsApi;
  readonly i18n: I18n;
  readonly clock: Clock;
  readonly logger: Logger;
  /** `🗓 /postN запланирован на …` for a scheduled post. */
  scheduledText(
    locale: Locale,
    post: { number: number; publishAt: Date | null; channelId: string | null },
    tenant: TenantContext,
  ): Promise<string>;
}

/** Posts handlers; the pipeline installs this composer last, capture is its last handler. */
export function createPostsComposer(deps: PostHandlerDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createDateTimeConversation(deps),
      DATETIME_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createSlotAddConversation(deps),
      SLOT_ADD_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createNoteRenameConversation({ i18n: deps.i18n, notes: deps.notes }),
      NOTE_RENAME_CONVERSATION,
    ),
  );
  registerSlotsMenu(composer, deps);
  registerScheduleList(composer, deps);
  registerNotesMenu(composer, deps);
  // `p|<n>|…` callbacks: the draft menu, then scheduling, then the card (each passes unknown args on).
  registerPostMenu(composer, deps);
  registerSchedulePicker(composer, deps);
  registerPostCard(composer, deps);
  registerCapture(composer, deps);
  return composer;
}
