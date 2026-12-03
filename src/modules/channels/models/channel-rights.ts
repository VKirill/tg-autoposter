import type { ChannelKind } from "./channel-kind.js";

/** What the service may need to do in a chat. */
export const CHANNEL_ACTIONS = ["publish", "edit", "delete", "pin", "invite", "welcome"] as const;
export type ChannelAction = (typeof CHANNEL_ACTIONS)[number];

/** Administrator rights copied from `getChatMember(chat, botId)`. */
export const BOT_RIGHT_NAMES = [
  "can_post_messages",
  "can_edit_messages",
  "can_delete_messages",
  "can_pin_messages",
  "can_invite_users",
  "can_manage_topics",
  "can_send_welcome_messages",
] as const;
export type BotRightName = (typeof BOT_RIGHT_NAMES)[number];

export const MEMBER_STATUSES = [
  "creator",
  "administrator",
  "member",
  "restricted",
  "left",
  "kicked",
] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export interface BotRightsSnapshot {
  readonly status: MemberStatus;
  readonly rights: Readonly<Record<BotRightName, boolean>>;
}

function isMemberStatus(value: string): value is MemberStatus {
  return (MEMBER_STATUSES as readonly string[]).includes(value);
}

/** Copies the rights the service cares about; an unknown status counts as `left`. */
export function snapshotFromChatMember(member: { readonly status: string }): BotRightsSnapshot {
  const fields = member as Readonly<Record<string, unknown>>;
  const rights = Object.fromEntries(
    BOT_RIGHT_NAMES.map((name) => [name, fields[name] === true]),
  ) as Record<BotRightName, boolean>;
  return { status: isMemberStatus(member.status) ? member.status : "left", rights };
}

function isAdmin(snap: BotRightsSnapshot): boolean {
  return snap.status === "administrator" || snap.status === "creator";
}

/**
 * Actions the bot can perform. In channels everything depends on explicit
 * rights (own posts can be edited and deleted with `can_post_messages`); in
 * groups an administrator can always post, edit and delete its own messages.
 */
export function allowedActions(
  kind: ChannelKind,
  snap: BotRightsSnapshot,
): ReadonlySet<ChannelAction> {
  const allowed = new Set<ChannelAction>();
  if (!isAdmin(snap)) return allowed;
  const r = snap.rights;
  if (kind === "channel") {
    if (r.can_post_messages) allowed.add("publish");
    if (r.can_edit_messages || r.can_post_messages) allowed.add("edit");
    if (r.can_delete_messages || r.can_post_messages) allowed.add("delete");
    if (r.can_edit_messages) allowed.add("pin");
  } else {
    allowed.add("publish");
    allowed.add("edit");
    allowed.add("delete");
    if (r.can_pin_messages) allowed.add("pin");
  }
  if (r.can_invite_users) allowed.add("invite");
  if (r.can_send_welcome_messages) allowed.add("welcome");
  return allowed;
}

/** Actions from `actions` the bot cannot perform, in input order. */
export function missingActions(
  kind: ChannelKind,
  snap: BotRightsSnapshot,
  actions: readonly ChannelAction[],
): ChannelAction[] {
  const allowed = allowedActions(kind, snap);
  return actions.filter((action) => !allowed.has(action));
}

/** Every action, for the rights checklist on the channel card. */
export function actionsForKind(_kind: ChannelKind): readonly ChannelAction[] {
  return CHANNEL_ACTIONS;
}

/** Actions every connected chat needs for posting. */
export const CORE_ACTIONS: readonly ChannelAction[] = ["publish", "edit", "delete", "pin"];

/** Actions needed only for join requests and welcome messages; the rest works without them. */
export const OPTIONAL_ACTIONS: readonly ChannelAction[] = ["invite", "welcome"];
