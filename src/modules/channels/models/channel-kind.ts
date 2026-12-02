/** Chat kinds the service can publish to. A forum is a supergroup with topics. */
export const CHANNEL_KINDS = ["channel", "group", "supergroup", "forum"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** Why a channel row stopped being active. */
export const DEACTIVATION_REASONS = [
  "bot_removed",
  "disconnected",
  "pending_approval",
  "chat_not_found",
  "migrated",
] as const;
export type DeactivationReason = (typeof DEACTIVATION_REASONS)[number];

/** Team roles inside one channel. */
export const MEMBER_ROLES = ["admin", "editor", "author"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** Maps a Telegram chat to a channel kind; private chats and unknown types → `null`. */
export function channelKindFromChat(chat: {
  type: string;
  is_forum?: boolean;
}): ChannelKind | null {
  switch (chat.type) {
    case "channel":
      return "channel";
    case "group":
      return "group";
    case "supergroup":
      return chat.is_forum === true ? "forum" : "supergroup";
    default:
      return null;
  }
}
