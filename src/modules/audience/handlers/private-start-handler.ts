import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { TenantContext } from "../../../shared/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { SubscriberService } from "../services/subscriber-service.js";

const SUB_PAYLOAD = /^sub_(\d+)$/;

export interface PrivateStartHandlerDeps {
  readonly subscribers: SubscriberService;
  readonly channels: Pick<ChannelsApi, "getChannelByNumber">;
}

/** `/start sub_<channelNumber>` deep link: the user opened the bot, so it can message them. */
export function registerPrivateStartHandler(
  composer: Composer<BotContext>,
  deps: PrivateStartHandlerDeps,
): void {
  composer.command("start", async (ctx, next) => {
    const match = SUB_PAYLOAD.exec(ctx.match.trim());
    const userId = ctx.from?.id;
    if (!match || userId === undefined) return next();
    const botTenant: TenantContext = {
      tenantId: ctx.botRecord.tenantId,
      botId: ctx.botRecord.id,
      actorTelegramId: userId,
      role: "owner",
    };
    const channel = await deps.channels.getChannelByNumber(botTenant, Number(match[1]));
    if (!channel) return next();
    await deps.subscribers.markReachableFromStart(ctx.botRecord.tenantId, ctx.botRecord.id, userId);
    ctx.log.info({ channelId: channel.id }, "subscriber reachable");
    await ctx.reply(ctx.t("audience-start-subscribed", { title: channel.title }));
  });
}
