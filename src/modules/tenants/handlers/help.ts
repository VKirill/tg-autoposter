import { Composer } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { InstanceService } from "../services/instance-service.js";

export interface HelpDeps {
  readonly instance: InstanceService;
  readonly config: {
    readonly supportUrl: string | undefined;
    readonly updatesChannelUrl: string | undefined;
    readonly sourceCodeUrl: string;
  };
}

function helpKeyboard(ctx: BotContext, config: HelpDeps["config"]): InlineKeyboardMarkup {
  const rows: InlineKeyboardMarkup["inline_keyboard"] = [];
  if (config.supportUrl) {
    rows.push([{ text: ctx.t("tenants-help-button-support"), url: config.supportUrl }]);
  }
  if (config.updatesChannelUrl) {
    rows.push([{ text: ctx.t("tenants-help-button-updates"), url: config.updatesChannelUrl }]);
  }
  rows.push([{ text: ctx.t("tenants-help-button-source"), url: config.sourceCodeUrl }]);
  return { inline_keyboard: rows };
}

/** `/help` and its main-menu button; available before the tenant access gate. */
export function createHelpComposer(deps: HelpDeps): Composer<BotContext> {
  const composer = new Composer<BotContext>();

  async function showHelp(ctx: BotContext): Promise<void> {
    if (ctx.callbackQuery) await ctx.answerCallbackQuery();
    const isAdmin = Boolean(
      ctx.from &&
      ctx.botRecord.kind === "primary" &&
      (await deps.instance.isInstanceAdmin(ctx.from.id)),
    );
    const text = isAdmin
      ? `${ctx.t("tenants-help-text")}\n${ctx.t("tenants-help-admin-line")}`
      : ctx.t("tenants-help-text");
    await ctx.reply(text, { reply_markup: helpKeyboard(ctx, deps.config) });
    ctx.log.debug(
      {
        botId: ctx.botRecord.id,
        tenantId: ctx.tenant?.tenantId ?? ctx.botRecord.tenantId,
        isAdmin,
      },
      "help shown",
    );
  }

  composer.chatType("private").command("help", showHelp);
  composer.callbackQuery("help|0|0", showHelp);
  return composer;
}
