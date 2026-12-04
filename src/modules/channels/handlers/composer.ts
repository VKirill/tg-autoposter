import { createConversation } from "@grammyjs/conversations";
import { Composer } from "grammy";
import type { Redis } from "ioredis";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import type {
  BotContext,
  BotConversationContext,
  PendingInputStore,
} from "../../../infrastructure/telegram/index.js";
import type { ChannelNotifier } from "../services/channel-notifier.js";
import type { ChannelService } from "../services/channel-service.js";
import type { TeamService } from "../services/team-service.js";
import type { TopicService } from "../services/topic-service.js";
import type { TenantDirectory } from "../types.js";
import { registerAddChannel } from "./add-channel.js";
import { registerChannelsMenu } from "./channels-menu.js";
import type { ChannelCardSections } from "./card-sections.js";
import { registerChatMigration } from "./chat-migration.js";
import { registerForumTopics } from "./forum-topics.js";
import { registerJoin } from "./join.js";
import { registerMyChatMember } from "./my-chat-member.js";
import { registerTeamMenu } from "./team-menu.js";
import { TIMEZONE_CONVERSATION, createTimezoneConversation } from "./timezone-conversation.js";

export interface ChannelHandlerDeps {
  readonly service: ChannelService;
  readonly team: TeamService;
  readonly topics: TopicService;
  readonly notifier: ChannelNotifier;
  readonly directory: TenantDirectory;
  readonly redis: Redis;
  readonly pendingInput: PendingInputStore;
  readonly i18n: I18n;
  readonly defaultTimezone: string;
  /** Renders the tenants main menu (injected by the composition root). */
  openMainMenu(ctx: BotContext): Promise<void>;
  /** May this user connect chats and manage them (tenant admins; Task 16 adds team rights). */
  canManageChannels(ctx: BotContext): Promise<boolean>;
  /** Buttons other modules add to the channel card (Task 31). */
  readonly cardSections?: ChannelCardSections;
}

/** Tenant owners and admins manage channels. */
export function isTenantAdmin(ctx: BotContext): boolean {
  return ctx.tenant?.role === "owner" || ctx.tenant?.role === "admin";
}

/** Every channels handler, installed right after the tenants composer. */
export function createChannelsComposer(deps: ChannelHandlerDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  registerForumTopics(composer, deps);
  registerMyChatMember(composer, deps);
  registerChatMigration(composer, deps);
  registerJoin(composer, deps);
  registerAddChannel(composer, deps);
  registerTeamMenu(composer, deps);
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createTimezoneConversation({
        service: deps.service,
        i18n: deps.i18n,
        ...(deps.cardSections ? { cardSections: deps.cardSections } : {}),
      }),
      TIMEZONE_CONVERSATION,
    ),
  );
  registerChannelsMenu(composer, deps);

  return composer;
}
