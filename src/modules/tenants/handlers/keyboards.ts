import type { InlineKeyboardMarkup, ReplyKeyboardMarkup } from "grammy/types";

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Callback data of the onboarding flow (each well under 64 bytes). */
export const ONBOARDING_CALLBACKS = { paste: "tn|paste", cancel: "tn|cancel" } as const;

export function botUrl(username: string): string {
  return `https://t.me/${username}`;
}

export function openBotKeyboard(t: Translate, usernames: readonly string[]): InlineKeyboardMarkup {
  return {
    inline_keyboard: usernames.map((username) => [
      { text: t("tenants-btn-open-bot", { username }), url: botUrl(username) },
    ]),
  };
}

export function pasteTokenKeyboard(t: Translate): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: t("tenants-btn-paste-token"), callback_data: ONBOARDING_CALLBACKS.paste }],
    ],
  };
}

/** Open buttons for the user's bots plus "Paste token" underneath. */
export function yourBotsKeyboard(t: Translate, usernames: readonly string[]): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      ...openBotKeyboard(t, usernames).inline_keyboard,
      ...pasteTokenKeyboard(t).inline_keyboard,
    ],
  };
}

export function cancelKeyboard(t: Translate): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: t("common-btn-cancel"), callback_data: ONBOARDING_CALLBACKS.cancel }],
    ],
  };
}

export function sourceCodeKeyboard(t: Translate, url: string): InlineKeyboardMarkup {
  return { inline_keyboard: [[{ text: t("tenants-btn-source-code"), url }]] };
}

/** Reply keyboard with the managed-bot button (private chats only). */
export function createBotKeyboard(t: Translate): ReplyKeyboardMarkup {
  return {
    keyboard: [
      [
        {
          text: t("tenants-btn-create-bot"),
          request_managed_bot: {
            request_id: 1,
            suggested_name: t("tenants-managed-suggested-name"),
          },
        },
      ],
      [{ text: t("common-btn-cancel") }],
    ],
    resize_keyboard: true,
    one_time_keyboard: true,
  } as ReplyKeyboardMarkup;
}
