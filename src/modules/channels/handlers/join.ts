import type { Composer } from "grammy";

import type { BotContext } from "../../../infrastructure/telegram/index.js";
import type { ChannelHandlerDeps } from "./composer.js";
import { displayName } from "./display.js";

const JOIN_PAYLOAD = /^join_([A-Za-z0-9_-]{22})$/;

/** `/start join_<token>`: a team invite link. Other payloads go on. */
export function registerJoin(composer: Composer<BotContext>, deps: ChannelHandlerDeps): void {
  composer.chatType("private").command("start", async (ctx, next) => {
    const match = JOIN_PAYLOAD.exec(ctx.match.trim());
    if (!match?.[1]) return next();
    const botId = ctx.botRecord.id;
    const tenantId = ctx.botRecord.tenantId;
    const result = await deps.team.acceptInvite({
      tenantId,
      botId,
      telegramUserId: ctx.from.id,
      token: match[1],
    });
    if (!result.ok) {
      await ctx.reply(ctx.t(result.error.messageKey, result.error.params as never));
      return;
    }
    const { channels, role, invitedBy } = result.value;
    const roleKey = `team-role-${role}`;
    await ctx.reply(
      ctx.t("team-joined", {
        channels: channels.map((channel) => `«${channel.title}»`).join(", "),
        role: ctx.t(roleKey),
      }),
    );
    // The access middleware ran before the membership existed.
    ctx.tenant = ctx.tenant ?? { tenantId, botId, actorTelegramId: ctx.from.id, role };
    await deps.openMainMenu(ctx);
    await deps.notifier.notifyUsers(
      botId,
      [invitedBy],
      "team-joined-notify",
      { name: await displayName(deps.directory, ctx.from.id) },
      { translatedParams: { role: roleKey } },
    );
  });
}
