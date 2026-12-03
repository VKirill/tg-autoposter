import { chmod, writeFile } from "node:fs/promises";
import path from "node:path";

import { gte, inArray } from "drizzle-orm";
import type { BotFullInfo } from "grammy/types";

import {
  bots,
  channels,
  telegramUsers,
  tenantUsers,
  tenants,
} from "../../src/infrastructure/db/schema.js";
import type { Database } from "../../src/infrastructure/db/index.js";
import {
  createSecretBox,
  generateWebhookSecret,
  hashWebhookSecret,
  parseEncryptionKey,
} from "../../src/infrastructure/crypto/index.js";
import type { BotRightsSnapshot } from "../../src/modules/channels/index.js";

export interface LoadBot {
  readonly botId: string;
  readonly secret: string;
  readonly ownerId: number;
  readonly channelId: string;
  readonly chatId: number;
  readonly telegramBotId: number;
}

export interface SeedBotsOptions {
  readonly db: Database;
  readonly encryptionKey: string;
  readonly dir: string;
  readonly publicBaseUrl?: string;
}

const BATCH_SIZE = 100;
const OWNER_BASE = 500_000_000;
const BOT_BASE = 7_000_000_000;
const CHAT_BASE = -1_001_000_000_000;

export function loadBotToken(telegramBotId: number): string {
  return `${telegramBotId}:${"A".repeat(35)}`;
}

function botInfo(telegramBotId: number, username: string): BotFullInfo {
  return {
    id: telegramBotId,
    is_bot: true,
    first_name: username,
    username,
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_guest_queries: false,
    supports_inline_queries: false,
    needs_inline_query_location: false,
    can_connect_to_business: false,
    has_main_web_app: false,
    has_topics_enabled: false,
    allows_users_to_create_topics: false,
    has_topic_sidebar: false,
    can_manage_bots: false,
    supports_join_request_queries: false,
  } as BotFullInfo;
}

function fullRights(): BotRightsSnapshot {
  return {
    status: "administrator",
    rights: {
      can_post_messages: true,
      can_edit_messages: true,
      can_delete_messages: true,
      can_pin_messages: true,
      can_invite_users: true,
      can_manage_topics: true,
      can_send_welcome_messages: true,
    },
  };
}

function ownerId(index: number): number {
  return OWNER_BASE + index;
}

function telegramBotId(index: number): number {
  return BOT_BASE + index;
}

function chatId(index: number): number {
  return CHAT_BASE - index;
}

/**
 * Inserts synthetic tenants, bots and one fully-righted channel per bot. The
 * fixed Telegram ids make runs idempotent: token ciphertexts and webhook
 * secret hashes are refreshed on every run, so rows left by an earlier run are reusable.
 */
export async function seedBots(count: number, options: SeedBotsOptions): Promise<LoadBot[]> {
  if (!Number.isInteger(count) || count < 1)
    throw new Error("bot count must be a positive integer");
  const secretBox = createSecretBox({ key: parseEncryptionKey(options.encryptionKey) });
  const result: LoadBot[] = [];

  await options.db
    .update(bots)
    .set({ status: "disabled", updatedAt: new Date() })
    .where(gte(bots.telegramBotId, BOT_BASE));

  for (let batchStart = 0; batchStart < count; batchStart += BATCH_SIZE) {
    const batchEnd = Math.min(count, batchStart + BATCH_SIZE);
    const indices = Array.from({ length: batchEnd - batchStart }, (_, i) => batchStart + i);
    const ownerIds = indices.map(ownerId);
    const botTelegramIds = indices.map(telegramBotId);
    const now = new Date();

    await options.db
      .insert(tenants)
      .values(indices.map((index) => ({ ownerTelegramUserId: ownerId(index) })))
      .onConflictDoNothing();
    await options.db
      .update(tenants)
      .set({ status: "active" })
      .where(inArray(tenants.ownerTelegramUserId, ownerIds));
    const tenantRows = await options.db
      .select()
      .from(tenants)
      .where(inArray(tenants.ownerTelegramUserId, ownerIds));
    const tenantByOwner = new Map(tenantRows.map((row) => [row.ownerTelegramUserId, row]));

    await options.db
      .insert(telegramUsers)
      .values(
        indices.map((index) => ({
          telegramUserId: ownerId(index),
          firstName: `Load owner ${index}`,
          username: `load_owner_${index}`,
          languageCode: "ru",
        })),
      )
      .onConflictDoNothing();

    const tenantUserRows = indices.flatMap((index) => {
      const tenant = tenantByOwner.get(ownerId(index));
      return tenant
        ? [{ tenantId: tenant.id, telegramUserId: ownerId(index), role: "owner" as const }]
        : [];
    });
    if (tenantUserRows.length !== indices.length) {
      throw new Error("load seed could not resolve every tenant");
    }
    await options.db.insert(tenantUsers).values(tenantUserRows).onConflictDoNothing();

    const secrets = new Map<number, string>();
    const botRowsInput = indices.flatMap((index) => {
      const tenant = tenantByOwner.get(ownerId(index));
      if (!tenant) return [];
      const id = telegramBotId(index);
      const username = `load_bot_${index}`;
      const secret = generateWebhookSecret();
      secrets.set(id, secret);
      return [
        {
          tenantId: tenant.id,
          telegramBotId: id,
          username,
          kind: "token" as const,
          status: "active" as const,
          encryptedToken: secretBox.encrypt(loadBotToken(id)),
          tokenUpdatedAt: now,
          webhookSecretHash: hashWebhookSecret(secret),
          webhookUrlSet: options.publicBaseUrl ?? null,
          botInfo: botInfo(id, username),
        },
      ];
    });
    await options.db.insert(bots).values(botRowsInput).onConflictDoNothing();
    const storedBots = await options.db
      .select()
      .from(bots)
      .where(inArray(bots.telegramBotId, botTelegramIds));
    const botByTelegramId = new Map(storedBots.map((row) => [row.telegramBotId, row]));

    // Rows from an earlier run keep their uuid, but receive this run's key and secret material.
    await Promise.all(
      storedBots.map((row) => {
        const index = row.telegramBotId - BOT_BASE;
        const tenant = tenantByOwner.get(ownerId(index));
        const secret = secrets.get(row.telegramBotId);
        if (!tenant || !secret) throw new Error("load seed lost a bot mapping");
        return options.db
          .update(bots)
          .set({
            tenantId: tenant.id,
            username: `load_bot_${index}`,
            kind: "token",
            status: "active",
            encryptedToken: secretBox.encrypt(loadBotToken(row.telegramBotId)),
            tokenUpdatedAt: now,
            webhookSecretHash: hashWebhookSecret(secret),
            webhookUrlSet: options.publicBaseUrl ?? null,
            botInfo: botInfo(row.telegramBotId, `load_bot_${index}`),
            lastError: null,
            lastErrorAt: null,
            updatedAt: now,
          })
          .where(inArray(bots.id, [row.id]));
      }),
    );

    const rights = fullRights();
    const channelInputs = indices.flatMap((index) => {
      const tenant = tenantByOwner.get(ownerId(index));
      const bot = botByTelegramId.get(telegramBotId(index));
      if (!tenant || !bot) return [];
      return [
        {
          tenantId: tenant.id,
          botId: bot.id,
          number: 1,
          telegramChatId: chatId(index),
          kind: "channel" as const,
          title: `Load channel ${index}`,
          timezone: "Europe/Moscow",
          isActive: true,
          botRights: rights,
          rightsCheckedAt: now,
          settings: { requireErid: false },
          createdBy: ownerId(index),
        },
      ];
    });
    await options.db.insert(channels).values(channelInputs).onConflictDoNothing();
    const botIds = storedBots.map((row) => row.id);
    await options.db
      .update(channels)
      .set({
        isActive: true,
        deactivatedReason: null,
        botRights: rights,
        rightsCheckedAt: now,
        settings: { requireErid: false },
        updatedAt: now,
      })
      .where(inArray(channels.botId, botIds));
    const channelRows = await options.db
      .select()
      .from(channels)
      .where(inArray(channels.botId, botIds));
    const channelByBotId = new Map(channelRows.map((row) => [row.botId, row]));

    for (const index of indices) {
      const id = telegramBotId(index);
      const bot = botByTelegramId.get(id);
      const secret = secrets.get(id);
      const channel = bot ? channelByBotId.get(bot.id) : undefined;
      if (!bot || !secret || !channel) throw new Error("load seed could not resolve every channel");
      result.push({
        botId: bot.id,
        secret,
        ownerId: ownerId(index),
        channelId: channel.id,
        chatId: chatId(index),
        telegramBotId: id,
      });
    }
  }

  const file = path.join(options.dir, "bots.json");
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
  return result;
}
