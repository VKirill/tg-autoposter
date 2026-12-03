import { sql } from "drizzle-orm";
import type { Api } from "grammy";
import type { BotFullInfo } from "grammy/types";

import type { SecretBox } from "../../../infrastructure/crypto/index.js";
import type { Database, DbOrTx } from "../../../infrastructure/db/index.js";
import { isLocale, type I18n, type Locale } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  botIdFromToken,
  describeTelegramError,
  isTokenRejected,
  type ApiFactory,
  type BotRegistry,
} from "../../../infrastructure/telegram/index.js";
import { systemClock, type Clock } from "../../../shared/index.js";
import { decidePrimaryAccess } from "../models/primary-access.js";
import { botRepository } from "../repositories/bot-repository.js";
import { instanceSettingsRepository } from "../repositories/instance-settings-repository.js";
import { telegramUserRepository } from "../repositories/telegram-user-repository.js";
import { tenantRepository } from "../repositories/tenant-repository.js";
import { INSTANCE_SETTING_KEYS, type BotRow } from "../schema.js";
import { invalidateWebhookSecretCache } from "./bot-credentials.js";
import {
  applyAdminCommands,
  applyBotCommands,
  registerUpdates,
  type UpdatesTarget,
} from "./bot-registration.js";
import { toBotView, type BotView } from "./bot-service.js";

export type PrimaryAccess = "admin" | "claimed_now" | "onboarding" | "private";

export interface InstanceService {
  ensurePrimaryBot(): Promise<BotView | null>;
  syncAdmins(): Promise<void>;
  claimOwnership(userId: number): Promise<"claimed" | "already_owner" | "denied">;
  resolvePrimaryAccess(userId: number): Promise<PrimaryAccess>;
  isInstanceAdmin(userId: number): Promise<boolean>;
  /** Configured instance admins plus the claimed self-hosted owner, when present. */
  listInstanceAdminIds(): Promise<readonly number[]>;
  getPrimaryBot(): Promise<BotView | null>;
  getInstanceTenantId(): Promise<string | null>;
  /**
   * Sets the /admin command menu in an instance admin's private chat with the primary bot.
   * Does nothing for other users; never throws.
   */
  refreshAdminCommands(api: Api, userId: number): Promise<void>;
}

export interface InstanceServiceDeps {
  readonly db: Database;
  readonly config: {
    readonly hostedMode: boolean;
    readonly updates: UpdatesTarget;
    readonly botToken: string | undefined;
    readonly adminTelegramIds: readonly number[];
  };
  readonly secretBox: SecretBox;
  readonly apiFactory: ApiFactory;
  readonly registry: BotRegistry;
  readonly i18n: I18n;
  readonly invalidateAccess?: (tenantId: string) => void;
  readonly logger: Logger;
  readonly clock?: Clock;
}

/** Serializes instance bootstrap and ownership claims across processes. */
async function lockInstance(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tg-autoposter:instance'))`);
}

function trimBase(url: string): string {
  return url.replace(/\/+$/, "");
}

/** The primary bot, the instance tenant and who may administer the instance. */
export function createInstanceService(deps: InstanceServiceDeps): InstanceService {
  const { db, config, secretBox, apiFactory, registry, i18n } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "instance" });
  const adminIds = config.adminTelegramIds;
  let primaryCache: BotView | null | undefined;

  async function claimedOwnerId(): Promise<number | null> {
    return instanceSettingsRepository.get<number>(
      db,
      INSTANCE_SETTING_KEYS.instanceOwnerTelegramUserId,
    );
  }

  async function instanceTenantId(): Promise<string | null> {
    return instanceSettingsRepository.get<string>(db, INSTANCE_SETTING_KEYS.instanceTenantId);
  }

  async function ensureInstanceTenant(): Promise<string> {
    return db.transaction(async (tx) => {
      await lockInstance(tx);
      const existing = await instanceSettingsRepository.get<string>(
        tx,
        INSTANCE_SETTING_KEYS.instanceTenantId,
      );
      if (existing) return existing;
      const claimed = await instanceSettingsRepository.get<number>(
        tx,
        INSTANCE_SETTING_KEYS.instanceOwnerTelegramUserId,
      );
      const tenant = await tenantRepository.insert(tx, {
        ownerTelegramUserId: adminIds[0] ?? claimed ?? null,
      });
      await instanceSettingsRepository.set(tx, INSTANCE_SETTING_KEYS.instanceTenantId, tenant.id);
      log.info({ tenantId: tenant.id }, "instance tenant created");
      return tenant.id;
    });
  }

  /** Inserts or refreshes the primary bot row; returns it and whether the token changed. */
  async function upsertPrimaryRow(
    token: string,
    tenantId: string,
    me: BotFullInfo | null,
  ): Promise<{ row: BotRow; tokenChanged: boolean }> {
    const telegramBotId = botIdFromToken(token);
    const row = await botRepository.findByTelegramBotId(db, telegramBotId);
    if (!row) {
      if (!me) throw new Error("primary bot info unavailable");
      const inserted = await botRepository.insert(db, {
        tenantId,
        telegramBotId,
        username: me.username ?? String(me.id),
        kind: "primary",
        encryptedToken: secretBox.encrypt(token),
        botInfo: me,
      });
      log.info({ tenantId, botId: inserted.id, telegramBotId }, "primary bot created");
      return { row: inserted, tokenChanged: true };
    }
    if (row.kind !== "primary") {
      throw new Error("BOT_TOKEN belongs to a bot connected as a tenant bot");
    }

    let stored: string | null;
    try {
      stored = secretBox.decrypt(row.encryptedToken);
    } catch {
      stored = null;
    }
    const tokenChanged = stored !== token;
    const patch = {
      ...(tokenChanged
        ? { encryptedToken: secretBox.encrypt(token), tokenUpdatedAt: clock.now() }
        : {}),
      ...(me ? { botInfo: me, username: me.username ?? row.username } : {}),
      ...(row.status !== "active" ? { status: "active" as const, lastError: null } : {}),
    };
    if (Object.keys(patch).length > 0) await botRepository.update(db, row.id, patch);
    if (tokenChanged) log.info({ botId: row.id, telegramBotId }, "primary bot token updated");
    return { row: { ...row, ...patch } as BotRow, tokenChanged };
  }

  async function listAdminIds(): Promise<readonly number[]> {
    const ids = new Set(adminIds);
    const claimed = config.hostedMode ? null : await claimedOwnerId();
    if (claimed !== null) ids.add(claimed);
    return Object.freeze([...ids]);
  }

  /** The command-menu language of one admin: the /lang choice, else Telegram's language. */
  async function adminCommandLocale(telegramUserId: number): Promise<Locale> {
    const row = await telegramUserRepository.findById(db, telegramUserId);
    return isLocale(row?.language) ? row.language : i18n.negotiate(row?.languageCode ?? undefined);
  }

  async function adminCommandChats(): Promise<readonly { chatId: number; locale: Locale }[]> {
    const chats: { chatId: number; locale: Locale }[] = [];
    for (const telegramUserId of await listAdminIds()) {
      chats.push({ chatId: telegramUserId, locale: await adminCommandLocale(telegramUserId) });
    }
    return chats;
  }

  async function claimOwnership(userId: number): Promise<"claimed" | "already_owner" | "denied"> {
    if (config.hostedMode || adminIds.length > 0) return "denied";
    return db.transaction(async (tx) => {
      await lockInstance(tx);
      const won = await instanceSettingsRepository.setIfAbsent(
        tx,
        INSTANCE_SETTING_KEYS.instanceOwnerTelegramUserId,
        userId,
      );
      if (!won) {
        const stored = await instanceSettingsRepository.get<number>(
          tx,
          INSTANCE_SETTING_KEYS.instanceOwnerTelegramUserId,
        );
        return stored === userId ? "already_owner" : "denied";
      }
      const tenantId = await instanceSettingsRepository.get<string>(
        tx,
        INSTANCE_SETTING_KEYS.instanceTenantId,
      );
      if (tenantId) {
        await tenantRepository.setOwner(tx, tenantId, userId);
        await tenantRepository.upsertUser(tx, tenantId, userId, "owner");
        deps.invalidateAccess?.(tenantId);
      }
      log.warn({ telegramUserId: userId, tenantId }, "instance owner claimed");
      return "claimed";
    });
  }

  return {
    async ensurePrimaryBot() {
      const token = config.botToken;
      if (!token) {
        log.warn("primary bot disabled: BOT_TOKEN not set");
        return null;
      }
      primaryCache = undefined;
      const tenantId = await ensureInstanceTenant();
      const telegramBotId = botIdFromToken(token);
      const api = apiFactory.createApi(token, log);

      let me: BotFullInfo | null = null;
      try {
        me = await api.getMe();
      } catch (error) {
        if (isTokenRejected(error)) {
          log.error({ telegramBotId }, "primary bot token rejected");
          throw new Error("BOT_TOKEN was rejected by Telegram", { cause: error });
        }
        if (!(await botRepository.findByTelegramBotId(db, telegramBotId))) throw error;
        log.warn(
          { telegramBotId, telegram: describeTelegramError(error) },
          "primary bot getMe failed, using cached info",
        );
      }

      const upserted = await upsertPrimaryRow(token, tenantId, me);
      const tokenChanged = upserted.tokenChanged;
      let row = upserted.row;
      await instanceSettingsRepository.set(db, INSTANCE_SETTING_KEYS.primaryBotId, row.id);

      const currentUrl = (await api.getWebhookInfo()).url ?? "";
      if (config.updates.mode === "webhook") {
        const base = config.updates.publicBaseUrl;
        const needsRegistration =
          !currentUrl.startsWith(`${trimBase(base)}/webhook/${row.id}/`) ||
          tokenChanged ||
          row.webhookSecretHash === null ||
          row.webhookUrlSet !== base;
        if (needsRegistration) {
          const registration = await registerUpdates(api, row.id, config.updates);
          await botRepository.update(db, row.id, registration);
          row = { ...row, ...registration };
          log.info({ botId: row.id }, "primary webhook registered");
        } else {
          log.info({ botId: row.id }, "primary webhook unchanged");
        }
      } else if (row.webhookUrlSet !== null || currentUrl !== "") {
        await api.deleteWebhook({ drop_pending_updates: false });
        await botRepository.update(db, row.id, { webhookSecretHash: null, webhookUrlSet: null });
        row = { ...row, webhookSecretHash: null, webhookUrlSet: null };
        log.info({ botId: row.id }, "primary webhook removed for polling");
      }

      await applyBotCommands(api, i18n, log.child({ botId: row.id }), {
        adminChats: await adminCommandChats(),
      });
      registry.invalidate(row.id);
      invalidateWebhookSecretCache(row.id);

      if (config.hostedMode) {
        try {
          await api.setMySettings({ can_manage_bots: true } as never);
        } catch (error) {
          log.warn(
            { botId: row.id, telegram: describeTelegramError(error) },
            "managed bots not enabled for primary bot",
          );
        }
        if (adminIds.length === 0) log.warn("hosted mode without admins");
      }

      log.info(
        {
          botId: row.id,
          telegramBotId: row.telegramBotId,
          mode: config.updates.mode,
          hosted: config.hostedMode,
        },
        "primary bot ready",
      );
      primaryCache = toBotView(row);
      return primaryCache;
    },

    async syncAdmins() {
      const tenantId = await instanceTenantId();
      const primaryBotId = await instanceSettingsRepository.get<string>(
        db,
        INSTANCE_SETTING_KEYS.primaryBotId,
      );
      if (!tenantId || !primaryBotId) return;

      const claimed = adminIds.length === 0 ? await claimedOwnerId() : null;
      const desired =
        adminIds.length > 0
          ? adminIds.map((id, index) => ({ id, role: index === 0 ? "owner" : "admin" }) as const)
          : claimed !== null
            ? [{ id: claimed, role: "owner" as const }]
            : [];

      await db.transaction(async (tx) => {
        await tenantRepository.removeUsersExcept(
          tx,
          tenantId,
          desired.map((member) => member.id),
        );
        await tenantRepository.setOwner(tx, tenantId, desired[0]?.id ?? null);
        for (const member of desired) {
          await tenantRepository.upsertUser(tx, tenantId, member.id, member.role);
        }
        deps.invalidateAccess?.(tenantId);
      });
      log.info({ tenantId, count: desired.length }, "instance admins synced");
    },

    claimOwnership,

    async resolvePrimaryAccess(userId) {
      const decision = decidePrimaryAccess({
        hostedMode: config.hostedMode,
        adminIds,
        claimedOwnerId: config.hostedMode || adminIds.length > 0 ? null : await claimedOwnerId(),
        userId,
      });
      if (decision !== "claim") return decision;
      const claim = await claimOwnership(userId);
      if (claim === "claimed") return "claimed_now";
      return claim === "already_owner" ? "admin" : "private";
    },

    async isInstanceAdmin(userId) {
      const decision = decidePrimaryAccess({
        hostedMode: config.hostedMode,
        adminIds,
        claimedOwnerId: config.hostedMode || adminIds.length > 0 ? null : await claimedOwnerId(),
        userId,
      });
      return decision === "admin";
    },

    listInstanceAdminIds: listAdminIds,

    async getPrimaryBot() {
      if (primaryCache !== undefined) return primaryCache;
      const primaryBotId = await instanceSettingsRepository.get<string>(
        db,
        INSTANCE_SETTING_KEYS.primaryBotId,
      );
      const row = primaryBotId ? await botRepository.findById(db, primaryBotId) : null;
      primaryCache = row ? toBotView(row) : null;
      return primaryCache;
    },

    getInstanceTenantId: instanceTenantId,

    async refreshAdminCommands(api, userId) {
      try {
        if (!(await listAdminIds()).includes(userId)) return;
        const locale = await adminCommandLocale(userId);
        await applyAdminCommands(api, i18n, log.child({ telegramUserId: userId }), {
          chatId: userId,
          locale,
        });
      } catch (error) {
        log.warn({ telegramUserId: userId, err: error }, "[FIX] admin commands refresh failed");
      }
    },
  };
}
