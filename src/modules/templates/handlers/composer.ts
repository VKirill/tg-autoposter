import { createConversation } from "@grammyjs/conversations";
import { Composer } from "grammy";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type { BotContext, BotConversationContext } from "../../../infrastructure/telegram/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import type { InteractionService } from "../services/interaction-service.js";
import type { WatermarkSettingsService } from "../services/watermark-settings-service.js";
import type { TemplateService } from "../services/template-service.js";
import { BUTTONS_CONVERSATION, createButtonsConversation } from "./conversations/buttons-input.js";
import { createHiddenConversation, HIDDEN_CONVERSATION } from "./conversations/hidden-input.js";
import { createQuizConversation, QUIZ_CONVERSATION } from "./conversations/quiz-input.js";
import {
  createReactionsConversation,
  REACTIONS_CONVERSATION,
} from "./conversations/reactions-input.js";
import {
  createSignatureConversation,
  SIGNATURE_CONVERSATION,
} from "./conversations/signature-input.js";
import { registerInteractionSetup } from "./interaction-setup.js";
import { registerTemplateMenu } from "./template-menu.js";
import {
  createWatermarkImageConversation,
  createWatermarkTextConversation,
  registerWatermarkMenu,
  WATERMARK_IMAGE_CONVERSATION,
  WATERMARK_TEXT_CONVERSATION,
} from "./watermark-menu.js";

export interface TemplateHandlerDeps {
  readonly templates: TemplateService;
  readonly watermarks: WatermarkSettingsService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber" | "requirePermission">;
  readonly posts: Pick<PostsApi, "getPostForEdit" | "refreshPreview">;
  readonly interactions: InteractionService;
  readonly i18n: I18n;
  readonly logger: Logger;
}

/** Template menu and its conversations; team members only (after the access gate). */
export function createTemplatesComposer(deps: TemplateHandlerDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  const conversationDeps = { i18n: deps.i18n, templates: deps.templates, logger: deps.logger };
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createSignatureConversation(conversationDeps),
      SIGNATURE_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createButtonsConversation(conversationDeps),
      BUTTONS_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createReactionsConversation(conversationDeps),
      REACTIONS_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createWatermarkTextConversation(deps),
      WATERMARK_TEXT_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createWatermarkImageConversation(deps),
      WATERMARK_IMAGE_CONVERSATION,
    ),
  );
  const interactionConversationDeps = {
    i18n: deps.i18n,
    interactions: deps.interactions,
    posts: deps.posts,
    logger: deps.logger,
  };
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createHiddenConversation(interactionConversationDeps),
      HIDDEN_CONVERSATION,
    ),
  );
  composer.use(
    createConversation<BotContext, BotConversationContext>(
      createQuizConversation(interactionConversationDeps),
      QUIZ_CONVERSATION,
    ),
  );
  registerInteractionSetup(composer, deps);
  registerTemplateMenu(composer, deps);
  registerWatermarkMenu(composer, deps);
  return composer;
}
