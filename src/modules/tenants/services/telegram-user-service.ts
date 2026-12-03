import type { User } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import { isLocale, type I18n, type Locale } from "../../../infrastructure/i18n/index.js";
import { telegramUserRepository } from "../repositories/telegram-user-repository.js";
import type { TelegramUserRow } from "../schema.js";

/** `last_seen_at` is diagnostic, so repeated updates may reuse a fresh profile. */
const TOUCH_CACHE_TTL_MS = 5 * 60_000;
const TOUCH_CACHE_LIMIT = 10_000;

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
  const touched = new Map<number, { row: TelegramUserRow; expiresAt: number }>();

  function cacheRow(row: TelegramUserRow): void {
    touched.delete(row.telegramUserId);
    touched.set(row.telegramUserId, { row, expiresAt: Date.now() + TOUCH_CACHE_TTL_MS });
    if (touched.size > TOUCH_CACHE_LIMIT) {
      const oldest = touched.keys().next().value;
      if (oldest !== undefined) touched.delete(oldest);
    }
  }

  function freshRow(userId: number): TelegramUserRow | null {
    const entry = touched.get(userId);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      touched.delete(userId);
      return null;
    }
    touched.delete(userId);
    touched.set(userId, entry);
    return entry.row;
  }

  return {
    async touch(user) {
      const cached = freshRow(user.id);
      if (
        cached &&
        cached.firstName === user.first_name &&
        cached.username === (user.username ?? null) &&
        cached.languageCode === (user.language_code ?? null)
      ) {
        return { language: isLocale(cached.language) ? cached.language : null };
      }
      const row = await telegramUserRepository.upsertSeen(db, {
        telegramUserId: user.id,
        firstName: user.first_name,
        username: user.username ?? null,
        languageCode: user.language_code ?? null,
      });
      cacheRow(row);
      return { language: isLocale(row.language) ? row.language : null };
    },

    async setLanguage(userId, locale) {
      await telegramUserRepository.setLanguage(db, userId, locale);
      const entry = touched.get(userId);
      if (entry) {
        touched.set(userId, { ...entry, row: { ...entry.row, language: locale } });
      }
    },

    async getLocale(userId, languageCode) {
      const row = freshRow(userId) ?? (await telegramUserRepository.findById(db, userId));
      if (isLocale(row?.language)) return row.language;
      // Without a live language code (jobs, notifications) use the stored one.
      return i18n.negotiate(languageCode ?? row?.languageCode ?? undefined);
    },
  };
}
