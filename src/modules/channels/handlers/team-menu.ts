import type { Composer } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import { backRow, mainMenuRow, type BotContext } from "../../../infrastructure/telegram/index.js";
import { encodeCallbackData, type DomainError, type TenantContext } from "../../../shared/index.js";
import {
  MEMBER_ROLES,
  PERMISSIONS,
  canManageMember,
  type EffectiveRole,
  type MemberRole,
} from "../models/permissions.js";
import type { TeamMemberView } from "../services/team-service.js";
import type { ChannelView } from "../types.js";
import type { ChannelHandlerDeps } from "./composer.js";
import { displayName, formatDateTime, showMenu } from "./display.js";

const ROLE_BY_LETTER: Readonly<Record<string, MemberRole>> = {
  a: "admin",
  e: "editor",
  w: "author",
};
const LETTER_BY_ROLE: Readonly<Record<MemberRole, string>> = {
  admin: "a",
  editor: "e",
  author: "w",
};

const ICONS: Readonly<Record<string, string>> = {
  tenant: "👑",
  admin: "🛠",
  editor: "✍️",
  author: "📝",
};

const TEAM_CALLBACK = /^tm\|(\d+)\|(.+)$/;

type TeamOrigin = "list" | "card";

function cb(channelNumber: number, arg: string): string {
  return encodeCallbackData("tm", channelNumber, arg);
}

function withOrigin(arg: string, origin: TeamOrigin): string {
  return origin === "card" ? `${arg}.c` : arg;
}

function splitOrigin(arg: string): { base: string; origin: TeamOrigin } {
  return arg.endsWith(".c")
    ? { base: arg.slice(0, -2), origin: "card" }
    : { base: arg, origin: "list" };
}

function roleLabel(ctx: BotContext, member: Pick<TeamMemberView, "role" | "scope">): string {
  if (member.scope === "tenant") return ctx.t("team-role-owner");
  return ctx.t(`team-role-${member.role}`);
}

function icon(member: Pick<TeamMemberView, "role" | "scope">): string {
  return member.scope === "tenant" ? (ICONS.tenant ?? "") : (ICONS[member.role] ?? "");
}

function rows(buttons: InlineKeyboardButton[], perRow: number): InlineKeyboardButton[][] {
  const result: InlineKeyboardButton[][] = [];
  for (let index = 0; index < buttons.length; index += perRow) {
    result.push(buttons.slice(index, index + perRow));
  }
  return result;
}

function isTenantScope(tenant: TenantContext): boolean {
  return tenant.role === "owner" || tenant.role === "admin";
}

/** `/team` and every `tm|…` button. */
export function registerTeamMenu(composer: Composer<BotContext>, deps: ChannelHandlerDeps): void {
  const { team, service, directory } = deps;

  async function renderForbidden(ctx: BotContext): Promise<void> {
    await showMenu(ctx, ctx.t("common-error-forbidden"), {
      inline_keyboard: [mainMenuRow(ctx.t)],
    });
  }

  async function canManageChannelTeam(
    tenant: TenantContext,
    channel: ChannelView,
  ): Promise<boolean> {
    return (await team.requirePermission(tenant, channel.id, "manage_team")).ok;
  }

  async function channelBackRow(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    origin: TeamOrigin,
  ): Promise<InlineKeyboardButton[]> {
    if (origin === "card") {
      return backRow(ctx.t, encodeCallbackData("ch", channel.number, "card"));
    }
    if (!isTenantScope(tenant)) {
      const manageable = await team.listChannelsWithPermission(tenant, "manage_team");
      if (manageable.length <= 1) return mainMenuRow(ctx.t);
    }
    return backRow(ctx.t, cb(0, "list"));
  }

  async function renderList(ctx: BotContext, tenant: TenantContext): Promise<void> {
    const channels = await team.listChannelsWithPermission(tenant, "manage_team");
    const tenantScope = isTenantScope(tenant);
    const first = channels[0];
    if (!tenantScope && channels.length === 1 && first) {
      await renderChannel(ctx, tenant, first, "list");
      return;
    }
    if (!tenantScope && channels.length === 0) {
      await renderForbidden(ctx);
      return;
    }
    const buttons: InlineKeyboardButton[] = channels.map((channel) => ({
      text: channel.title,
      callback_data: cb(channel.number, "ch"),
    }));
    if (tenantScope) buttons.push({ text: ctx.t("team-all-channels"), callback_data: cb(0, "ch") });
    await showMenu(ctx, ctx.t("team-choose-channel"), {
      inline_keyboard: [...rows(buttons, 1), mainMenuRow(ctx.t)],
    });
  }

  async function renderAllChannels(ctx: BotContext, tenant: TenantContext): Promise<void> {
    const admins = await team.listTenantAdmins(tenant);
    const lines = [ctx.t("team-all-channels")];
    for (const admin of admins) {
      lines.push(`${icon(admin)} ${await displayName(directory, admin.telegramUserId)}`);
    }
    await showMenu(ctx, lines.join("\n"), {
      inline_keyboard: [
        [{ text: ctx.t("team-btn-invite"), callback_data: cb(0, "inv") }],
        backRow(ctx.t, cb(0, "list")),
      ],
    });
  }

  async function renderChannel(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    origin: TeamOrigin,
  ): Promise<void> {
    if (!(await canManageChannelTeam(tenant, channel))) {
      await renderForbidden(ctx);
      return;
    }
    const members = await team.listMembers(tenant, channel.id);
    const lines = [ctx.t("team-title", { title: channel.title })];
    const buttons: InlineKeyboardButton[] = [];
    for (const member of members) {
      const name = await displayName(directory, member.telegramUserId);
      lines.push(`${icon(member)} ${name} — ${roleLabel(ctx, member)}`);
      if (member.scope === "channel") {
        buttons.push({
          text: `${icon(member)} ${name}`,
          callback_data: cb(channel.number, withOrigin(`m.${member.telegramUserId}`, origin)),
        });
      }
    }
    await showMenu(ctx, lines.join("\n"), {
      inline_keyboard: [
        ...rows(buttons, 1),
        [
          {
            text: ctx.t("team-btn-invite"),
            callback_data: cb(channel.number, withOrigin("inv", origin)),
          },
        ],
        await channelBackRow(ctx, tenant, channel, origin),
      ],
    });
  }

  async function renderMember(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView,
    userId: number,
    origin: TeamOrigin,
  ): Promise<void> {
    const members = await team.listMembers(tenant, channel.id);
    const member = members.find((m) => m.scope === "channel" && m.telegramUserId === userId);
    if (!member) {
      await renderChannel(ctx, tenant, channel, origin);
      return;
    }
    const n = channel.number;
    const name = await displayName(directory, userId);
    const roleButtons = MEMBER_ROLES.map((role) => ({
      text: `${member.role === role ? "• " : ""}${ctx.t(`team-role-${role}`)}`,
      callback_data: cb(n, withOrigin(`r.${userId}.${LETTER_BY_ROLE[role]}`, origin)),
    }));
    const permissionButtons = PERMISSIONS.map((permission, index) => ({
      text: `${member.permissions.has(permission) ? "✓" : "✗"} ${ctx.t(`team-perm-${permission}`)}`,
      callback_data: cb(n, withOrigin(`p.${userId}.${index}`, origin)),
    }));
    await showMenu(ctx, `${icon(member)} ${name} — ${roleLabel(ctx, member)}`, {
      inline_keyboard: [
        roleButtons,
        ...rows(permissionButtons, 2),
        [
          {
            text: ctx.t("team-btn-remove"),
            callback_data: cb(n, withOrigin(`rm.${userId}`, origin)),
          },
        ],
        backRow(ctx.t, cb(n, withOrigin("ch", origin))),
      ],
    });
  }

  async function renderInviteRoles(
    ctx: BotContext,
    tenant: TenantContext,
    channel: ChannelView | null,
    origin: TeamOrigin,
  ): Promise<void> {
    const n = channel?.number ?? 0;
    const actor: { role: EffectiveRole; scope: "tenant" | "channel" } | null = channel
      ? await team.getEffectiveRole(tenant, channel.id)
      : { role: tenant.role, scope: "tenant" };
    const roles = MEMBER_ROLES.filter((role) => actor && canManageMember(actor, role));
    await showMenu(ctx, ctx.t("team-choose-role"), {
      inline_keyboard: [
        roles.map((role) => ({
          text: ctx.t(`team-role-${role}`),
          callback_data: cb(n, withOrigin(`inv.${LETTER_BY_ROLE[role]}`, origin)),
        })),
        backRow(ctx.t, cb(n, withOrigin("ch", origin))),
      ],
    });
  }

  async function fail(ctx: BotContext, error: DomainError): Promise<void> {
    await ctx.answerCallbackQuery({
      text: ctx.t(error.messageKey, error.params as never),
      show_alert: true,
    });
  }

  composer.chatType("private").command("team", async (ctx) => {
    if (!ctx.tenant) return;
    await renderList(ctx, ctx.tenant);
  });

  composer.callbackQuery(TEAM_CALLBACK, async (ctx) => {
    const tenant = ctx.tenant;
    if (!tenant) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-forbidden"), show_alert: true });
      return;
    }
    const number = Number(ctx.match[1]);
    const rawArg = ctx.match[2] ?? "";
    const { base: arg, origin } = splitOrigin(rawArg);
    const channel = number === 0 ? null : await service.getChannelByNumber(tenant, number);
    if (number !== 0 && !channel) {
      await ctx.answerCallbackQuery({ text: ctx.t("channels-error-not-found") });
      return;
    }

    if (arg === "list") {
      await ctx.answerCallbackQuery();
      ctx.log.debug({ screen: "team-chooser", origin: "team-channel" }, "team back");
      await renderList(ctx, tenant);
      return;
    }
    if (arg === "ch") {
      await ctx.answerCallbackQuery();
      ctx.log.debug(
        { screen: channel ? "team-channel" : "team-all-channels", origin },
        "team back",
      );
      if (channel) {
        await renderChannel(ctx, tenant, channel, origin);
      } else if (isTenantScope(tenant)) {
        await renderAllChannels(ctx, tenant);
      } else {
        await renderForbidden(ctx);
      }
      return;
    }

    if (channel && !(await canManageChannelTeam(tenant, channel))) {
      await ctx.answerCallbackQuery();
      await renderForbidden(ctx);
      return;
    }
    if (!channel && !isTenantScope(tenant)) {
      await ctx.answerCallbackQuery();
      await renderForbidden(ctx);
      return;
    }

    if (arg === "inv") {
      await ctx.answerCallbackQuery();
      await renderInviteRoles(ctx, tenant, channel, origin);
      return;
    }

    const invite = /^inv\.([aew])$/.exec(arg);
    if (invite?.[1]) {
      const role = ROLE_BY_LETTER[invite[1]];
      if (!role) return;
      const result = await team.createInvite(tenant, { channelId: channel?.id ?? null, role });
      if (!result.ok) return fail(ctx, result.error);
      await ctx.answerCallbackQuery();
      const teamCallback = channel ? cb(channel.number, withOrigin("ch", origin)) : cb(0, "ch");
      await ctx.reply(
        ctx.t("team-invite-created", {
          role: ctx.t(`team-role-${role}`),
          expires: formatDateTime(
            result.value.expiresAt,
            ctx.locale,
            channel?.timezone ?? deps.defaultTimezone,
          ),
          link: result.value.link,
        }),
        { reply_markup: { inline_keyboard: [backRow(ctx.t, teamCallback)] } },
      );
      return;
    }

    const memberAction = /^(m|rm|rmok|r|p)\.(\d+)(?:\.([a-z0-9]+))?$/.exec(arg);
    if (!channel || !memberAction?.[1] || !memberAction[2]) {
      await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
      return;
    }
    const [, action, userText, extra] = memberAction;
    const userId = Number(userText);
    switch (action) {
      case "m":
        await ctx.answerCallbackQuery();
        await renderMember(ctx, tenant, channel, userId, origin);
        return;
      case "r": {
        const role = extra ? ROLE_BY_LETTER[extra] : undefined;
        if (!role) break;
        const result = await team.setRole(tenant, channel.id, userId, role);
        if (!result.ok) return fail(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderMember(ctx, tenant, channel, userId, origin);
        return;
      }
      case "p": {
        const result = await team.togglePermission(tenant, channel.id, userId, Number(extra));
        if (!result.ok) return fail(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderMember(ctx, tenant, channel, userId, origin);
        return;
      }
      case "rm":
        await ctx.answerCallbackQuery();
        await showMenu(
          ctx,
          ctx.t("team-confirm-remove", { name: await displayName(directory, userId) }),
          {
            inline_keyboard: [
              [
                {
                  text: ctx.t("common-btn-confirm"),
                  callback_data: cb(channel.number, withOrigin(`rmok.${userId}`, origin)),
                },
                {
                  text: ctx.t("common-btn-cancel"),
                  callback_data: cb(channel.number, withOrigin(`m.${userId}`, origin)),
                },
              ],
            ],
          },
        );
        return;
      case "rmok": {
        const result = await team.removeMember(tenant, channel.id, userId);
        if (!result.ok) return fail(ctx, result.error);
        await ctx.answerCallbackQuery();
        await renderChannel(ctx, tenant, channel, origin);
        return;
      }
    }
    await ctx.answerCallbackQuery({ text: ctx.t("common-error-expired") });
  });
}
