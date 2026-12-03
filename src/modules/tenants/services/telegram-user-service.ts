import type { User } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import { isLocale, type I18n, type Locale } from "../../../infrastructure/i18n/index.js";
import { telegramUserRepository } from "../repositories/telegram-user-repository.js";

export interface TelegramUserService {
  /** Records that the user was seen; returns the language chosen in /lang, if any. */
  touch(user: User): Promise<{ language: Locale | null }>;
  setLanguage(userId: number, locale: Locale | null): Promise<void>;
  /** The stored language, or the best match for Telegram's `language_code`. */
  getLocale(userId: number, languageCode: string | undefined): Promise<Locale>;
}

export function createTelegramUserService(deps: {
  readonly db: Database;
  readonly i18n: I18n;
}): TelegramUserService {
  const { db, i18n } = deps;
  return {
    async touch(user) {
      const row = await telegramUserRepository.upsertSeen(db, {
        telegramUserId: user.id,
        firstName: user.first_name,
        username: user.username ?? null,
        languageCode: user.language_code ?? null,
      });
      return { language: isLocale(row.language) ? row.language : null };
    },

    async setLanguage(userId, locale) {
      await telegramUserRepository.setLanguage(db, userId, locale);
    },

    async getLocale(userId, languageCode) {
      const row = await telegramUserRepository.findById(db, userId);
      if (isLocale(row?.language)) return row.language;
      // Without a live language code (jobs, notifications) use the stored one.
      return i18n.negotiate(languageCode ?? row?.languageCode ?? undefined);
    },
  };
}
