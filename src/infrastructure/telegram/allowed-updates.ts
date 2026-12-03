/** Update types every bot receives (passed to `setWebhook` and `bot.start`). */
export const ALLOWED_UPDATES = [
  "message",
  "edited_message",
  "callback_query",
  "my_chat_member",
  "chat_member",
  "chat_join_request",
  "managed_bot",
  "channel_post",
] as const;

export type AllowedUpdate = (typeof ALLOWED_UPDATES)[number];
