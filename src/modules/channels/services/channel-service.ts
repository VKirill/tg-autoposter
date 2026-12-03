import { GrammyError } from "grammy";
import type { ChatFullInfo } from "grammy/types";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { describeTelegramError } from "../../../infrastructure/telegram/index.js";
import {
  DomainError,
  MINUTE_MS,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import { channelKindFromChat } from "../models/channel-kind.js";
import { normalizeChannelSettings } from "../models/channel-settings.js";
import {
  allowedActions,
  missingActions,
  snapshotFromChatMember,
  type ChannelAction,
} from "../models/channel-rights.js";
import type { Permission } from "../models/permissions.js";
import { isValidTimeZone } from "../models/timezones.js";
import { channelRepository } from "../repositories/channel-repository.js";
import { memberRepository } from "../repositories/member-repository.js";
import type { ChannelRow } from "../schema.js";
import type { BotApiProvider, ChannelView, TenantDirectory } from "../types.js";

/** Rights older than this are re-read from Telegram before an action. */
export const RIGHTS_CACHE_TTL_MS = 10 * MINUTE_MS;

export type ConnectSource = "my_chat_member" | "chat_shared";

export interface ConnectChatInput {
  readonly tenantId: string;
  readonly botId: string;
  readonly chatId: number;
  /** Telegram user who added the bot or picked the chat; `null` if unknown. */
  readonly addedBy: number | null;
  readonly source: ConnectSource;
}

export interface ConnectChatResult {
  readonly channel: ChannelView;
  readonly inserted: boolean;
  /** True when the adder may connect chats, so the channel is (or stays) active. */
  readonly activated: boolean;
}

/** Extra trust for the adder beyond tenant admins (Task 16: `manage_channel`). */
export type AdderCheck = (input: {
  tenantId: string;
  botId: string;
  telegramUserId: number;
}) => Promise<boolean>;

/** Team permission check (the team service), injected to avoid a cycle. */
export type PermissionGate = (
  tenant: TenantContext,
  channelId: string,
  permission: Permission,
) => Promise<Result<unknown, DomainError>>;

export interface ChannelCard {
  readonly channel: ChannelView;
  readonly allowed: ReadonlySet<ChannelAction>;
  readonly memberCount: number;
  readonly discussionTitle: string | null;
}

export interface RequireRightsOptions {
  readonly maxAgeMs?: number;
  /** Always read the rights from Telegram. */
  readonly live?: boolean;
}

export interface ChannelService {
  connectChat(input: ConnectChatInput): Promise<Result<ConnectChatResult, DomainError>>;
  markRemoved(
    botId: string,
    chatId: number,
    reason: "bot_removed" | "chat_not_found",
  ): Promise<ChannelView | null>;
  requireRights(
    tenant: Pick<TenantContext, "tenantId">,
    channelId: string,
    actions: readonly ChannelAction[],
    options?: RequireRightsOptions,
  ): Promise<Result<ChannelView, DomainError>>;
  refreshRights(channelId: string, tenantId: string): Promise<ChannelView | null>;
  getChannel(tenant: Pick<TenantContext, "tenantId">, id: string): Promise<ChannelView | null>;
  getChannelByNumber(tenant: TenantContext, number: number): Promise<ChannelView | null>;
  getChannelByChat(botId: string, telegramChatId: number): Promise<ChannelView | null>;
  listChannels(
    tenant: TenantContext,
    options: { activeOnly: boolean },
  ): Promise<readonly ChannelView[]>;
  activateChannel(
    tenant: Pick<TenantContext, "tenantId">,
    id: string,
  ): Promise<Result<ChannelView, DomainError>>;
  setTimezone(
    tenant: TenantContext,
    channelId: string,
    timezone: string,
  ): Promise<Result<ChannelView, DomainError>>;
  /** Stops posting; the bot stays in the chat. */
  disconnect(tenant: TenantContext, channelId: string): Promise<Result<ChannelView, DomainError>>;
  /** Reads the rights live, then makes the channel active again. */
  reconnect(tenant: TenantContext, channelId: string): Promise<Result<ChannelView, DomainError>>;
  getCard(tenant: TenantContext, channelId: string): Promise<ChannelCard | null>;
  /** A group was upgraded to a supergroup and got a new chat id. */
  migrateChat(botId: string, oldChatId: number, newChatId: number): Promise<void>;
  registerAdderCheck(check: AdderCheck): void;
}

const ROLE_RANK = { admin: 3, editor: 2, author: 1 } as const;

export interface ChannelServiceDeps {
  readonly db: Database;
  readonly getBotApi: BotApiProvider;
  readonly directory: TenantDirectory;
  readonly config: { readonly defaultTimezone: string };
  readonly requirePermission: PermissionGate;
  readonly logger: Logger;
  readonly clock?: Clock;
}

export function toChannelView(row: ChannelRow): ChannelView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    botId: row.botId,
    number: row.number,
    telegramChatId: row.telegramChatId,
    kind: row.kind,
    title: row.title,
    username: row.username,
    timezone: row.timezone,
    isActive: row.isActive,
    deactivatedReason: row.deactivatedReason,
    discussionChatId: row.discussionChatId,
    rights: row.botRights,
    rightsCheckedAt: row.rightsCheckedAt,
    settings: normalizeChannelSettings(row.settings),
  };
}

/** Telegram says the chat is gone or the bot is out of it. */
function removalReason(error: unknown): "bot_removed" | "chat_not_found" | null {
  if (!(error instanceof GrammyError)) return null;
  if (error.error_code === 403) return "bot_removed";
  if (error.error_code === 400 && /chat not found/i.test(error.description)) {
    return "chat_not_found";
  }
  return null;
}

export function createChannelService(deps: ChannelServiceDeps): ChannelService {
  const { db, directory } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "channel-service" });
  const adderChecks: AdderCheck[] = [];

  async function adderIsTrusted(input: ConnectChatInput): Promise<boolean> {
    if (input.addedBy === null) return false;
    const admins = await directory.listTenantAdminIds(input.tenantId);
    if (admins.includes(input.addedBy)) return true;
    for (const check of adderChecks) {
      const trusted = await check({
        tenantId: input.tenantId,
        botId: input.botId,
        telegramUserId: input.addedBy,
      });
      if (trusted) return true;
    }
    return false;
  }

  async function markRemovedRow(
    row: ChannelRow,
    reason: "bot_removed" | "chat_not_found",
  ): Promise<ChannelView> {
    await channelRepository.setActive(db, row.tenantId, row.id, false, reason);
    log.info(
      { tenantId: row.tenantId, botId: row.botId, channelId: row.id, reason },
      "channel removed",
    );
    return toChannelView({ ...row, isActive: false, deactivatedReason: reason });
  }

  async function refreshRow(row: ChannelRow): Promise<ChannelView> {
    const handle = await deps.getBotApi(row.botId);
    if (!handle) {
      log.warn({ channelId: row.id, botId: row.botId }, "rights refresh skipped: bot unavailable");
      return toChannelView(row);
    }
    try {
      const member = await handle.api.getChatMember(row.telegramChatId, handle.telegramBotId);
      const snap = snapshotFromChatMember(member);
      const now = clock.now();
      await channelRepository.updateRights(db, row.id, snap, now);
      const view = toChannelView({ ...row, botRights: snap, rightsCheckedAt: now });
      log.debug(
        { channelId: row.id, missing: missingActions(row.kind, snap, ["publish"]) },
        "rights refreshed",
      );
      return view;
    } catch (error) {
      const reason = removalReason(error);
      if (reason) return markRemovedRow(row, reason);
      throw error;
    }
  }

  const service: ChannelService = {
    async connectChat(input) {
      const { tenantId, botId, chatId } = input;
      const handle = await deps.getBotApi(botId);
      if (!handle) {
        return err(new DomainError("channel_not_found", "channels-error-not-found"));
      }
      let chat: ChatFullInfo;
      let member: Awaited<ReturnType<typeof handle.api.getChatMember>>;
      try {
        chat = await handle.api.getChat(chatId);
        member = await handle.api.getChatMember(chatId, handle.telegramBotId);
      } catch (error) {
        if (
          error instanceof GrammyError &&
          (error.error_code === 400 || error.error_code === 403)
        ) {
          const summary = describeTelegramError(error);
          log.warn(
            {
              tenantId,
              botId,
              chatId,
              errorCode: summary.errorCode,
              description: summary.description,
            },
            "channel connect failed",
          );
          return err(new DomainError("channel_not_found", "channels-error-not-found"));
        }
        throw error;
      }
      const kind = channelKindFromChat(chat);
      if (!kind) {
        return err(new DomainError("channel_kind_unsupported", "channels-error-kind"));
      }
      const snap = snapshotFromChatMember(member);
      const trusted = await adderIsTrusted(input);
      const title = chat.title ?? String(chatId);

      const { row, inserted } = await db.transaction(async (tx) => {
        const existing = await channelRepository.findByChat(tx, botId, chatId);
        const number =
          existing?.number ?? (await directory.nextTenantNumber(tx, tenantId, "channel"));
        return channelRepository.insertOrUpdateByChat(tx, {
          tenantId,
          botId,
          number,
          telegramChatId: chatId,
          kind,
          title,
          username: chat.username ?? null,
          timezone: deps.config.defaultTimezone,
          botRights: snap,
          rightsCheckedAt: clock.now(),
          discussionChatId: kind === "channel" ? (chat.linked_chat_id ?? null) : null,
          createdBy: input.addedBy,
        });
      });

      let current = row;
      // A new chat, or one the bot had left, waits for approval when the adder is not trusted.
      if (!trusted && (inserted || !row.isActive)) {
        await channelRepository.setActive(db, tenantId, row.id, false, "pending_approval");
        current = { ...row, isActive: false, deactivatedReason: "pending_approval" };
      } else if (!row.isActive && trusted) {
        await channelRepository.setActive(db, tenantId, row.id, true, null);
        current = { ...row, isActive: true, deactivatedReason: null };
      }
      const activated = current.isActive;
      log.info(
        {
          tenantId,
          botId,
          channelId: row.id,
          chatId,
          kind,
          inserted,
          activated,
          source: input.source,
        },
        "channel connected",
      );
      return ok({ channel: toChannelView(current), inserted, activated });
    },

    async markRemoved(botId, chatId, reason) {
      const row = await channelRepository.findByChat(db, botId, chatId);
      if (!row) return null;
      return markRemovedRow(row, reason);
    },

    async requireRights(tenant, channelId, actions, options = {}) {
      const row = await channelRepository.findById(db, tenant.tenantId, channelId);
      if (!row) return err(new DomainError("channel_not_found", "channels-error-not-found"));
      if (!row.isActive) {
        return err(
          new DomainError("channel_inactive", "channels-error-inactive", { title: row.title }),
        );
      }
      const ageMs = clock.nowMs() - row.rightsCheckedAt.getTime();
      let view: ChannelView;
      if (options.live || ageMs > (options.maxAgeMs ?? RIGHTS_CACHE_TTL_MS)) {
        view = await refreshRow(row);
        if (!view.isActive) {
          return err(
            new DomainError("channel_inactive", "channels-error-inactive", { title: row.title }),
          );
        }
      } else {
        view = toChannelView(row);
        log.debug({ channelId, ageMs }, "rights cache hit");
      }
      const missing = missingActions(view.kind, view.rights, actions);
      if (missing.length > 0) {
        log.warn({ tenantId: tenant.tenantId, channelId, missing }, "channel rights missing");
        return err(
          new DomainError("channel_rights_missing", "channels-error-rights-missing", {
            title: view.title,
            missing: missing.join(","),
          }),
        );
      }
      return ok(view);
    },

    async refreshRights(channelId, tenantId) {
      const row = await channelRepository.findById(db, tenantId, channelId);
      return row ? refreshRow(row) : null;
    },

    async getChannel(tenant, id) {
      const row = await channelRepository.findById(db, tenant.tenantId, id);
      return row ? toChannelView(row) : null;
    },

    async getChannelByNumber(tenant, number) {
      const row = await channelRepository.findByNumber(db, tenant.tenantId, tenant.botId, number);
      return row ? toChannelView(row) : null;
    },

    async getChannelByChat(botId, telegramChatId) {
      const row = await channelRepository.findByChat(db, botId, telegramChatId);
      return row ? toChannelView(row) : null;
    },

    async listChannels(tenant, options) {
      const rows = await channelRepository.listByBot(db, tenant.tenantId, tenant.botId, options);
      return rows.map(toChannelView);
    },

    async activateChannel(tenant, id) {
      const row = await channelRepository.findById(db, tenant.tenantId, id);
      if (!row) return err(new DomainError("channel_not_found", "channels-error-not-found"));
      if (!row.isActive) {
        await channelRepository.setActive(db, tenant.tenantId, id, true, null);
        log.info({ tenantId: tenant.tenantId, channelId: id }, "channel activated");
      }
      return ok(toChannelView({ ...row, isActive: true, deactivatedReason: null }));
    },

    async setTimezone(tenant, channelId, timezone) {
      const allowed = await deps.requirePermission(tenant, channelId, "manage_channel");
      if (!allowed.ok) return allowed;
      if (!isValidTimeZone(timezone)) {
        return err(new DomainError("channel_timezone_invalid", "channels-timezone-invalid"));
      }
      await channelRepository.setTimezone(db, tenant.tenantId, channelId, timezone);
      const row = await channelRepository.findById(db, tenant.tenantId, channelId);
      if (!row) return err(new DomainError("channel_not_found", "channels-error-not-found"));
      log.info({ tenantId: tenant.tenantId, channelId }, "channel timezone changed");
      return ok(toChannelView(row));
    },

    async disconnect(tenant, channelId) {
      const allowed = await deps.requirePermission(tenant, channelId, "manage_channel");
      if (!allowed.ok) return allowed;
      const row = await channelRepository.findById(db, tenant.tenantId, channelId);
      if (!row) return err(new DomainError("channel_not_found", "channels-error-not-found"));
      await channelRepository.setActive(db, tenant.tenantId, channelId, false, "disconnected");
      log.info({ tenantId: tenant.tenantId, channelId, reason: "disconnected" }, "channel removed");
      return ok(toChannelView({ ...row, isActive: false, deactivatedReason: "disconnected" }));
    },

    async reconnect(tenant, channelId) {
      const allowed = await deps.requirePermission(tenant, channelId, "manage_channel");
      if (!allowed.ok) return allowed;
      const row = await channelRepository.findById(db, tenant.tenantId, channelId);
      if (!row) return err(new DomainError("channel_not_found", "channels-error-not-found"));
      const refreshed = await refreshRow({ ...row, isActive: true });
      if (
        refreshed.deactivatedReason === "bot_removed" ||
        refreshed.deactivatedReason === "chat_not_found"
      ) {
        return err(
          new DomainError("channel_inactive", "channels-error-inactive", { title: row.title }),
        );
      }
      await channelRepository.setActive(db, tenant.tenantId, channelId, true, null);
      log.info({ tenantId: tenant.tenantId, channelId }, "channel activated");
      return ok({ ...refreshed, isActive: true, deactivatedReason: null });
    },

    async getCard(tenant, channelId) {
      const row = await channelRepository.findById(db, tenant.tenantId, channelId);
      if (!row || row.botId !== tenant.botId) return null;
      const channel = toChannelView(row);
      const memberCount = await memberRepository.countMembers(db, tenant.tenantId, channelId);
      let discussionTitle: string | null = null;
      if (row.discussionChatId !== null) {
        try {
          const handle = await deps.getBotApi(row.botId);
          const chat = handle ? await handle.api.getChat(row.discussionChatId) : null;
          discussionTitle = chat?.title ?? null;
        } catch (error) {
          log.debug(
            { channelId, telegram: describeTelegramError(error) },
            "discussion title unavailable",
          );
        }
      }
      return {
        channel,
        allowed: allowedActions(row.kind, row.botRights),
        memberCount,
        discussionTitle,
      };
    },

    async migrateChat(botId, oldChatId, newChatId) {
      const old = await channelRepository.findByChat(db, botId, oldChatId);
      if (!old) return;
      const target = await channelRepository.findByChat(db, botId, newChatId);
      await db.transaction(async (tx) => {
        if (!target) {
          await channelRepository.migrateChatId(tx, old.id, newChatId, "supergroup");
          return;
        }
        // The supergroup is already connected: move the team over, keep the higher role.
        const members = await memberRepository.listMembers(tx, old.tenantId, old.id);
        for (const member of members) {
          const existing = await memberRepository.findMember(
            tx,
            target.tenantId,
            target.id,
            member.telegramUserId,
          );
          if (existing && ROLE_RANK[existing.role] >= ROLE_RANK[member.role]) continue;
          await memberRepository.upsertMember(tx, {
            channelId: target.id,
            tenantId: target.tenantId,
            telegramUserId: member.telegramUserId,
            role: member.role,
            invitedBy: member.invitedBy,
          });
        }
        await channelRepository.setActive(tx, old.tenantId, old.id, false, "migrated");
      });
      log.info(
        { channelId: old.id, oldChatId, newChatId, merged: target !== null },
        "channel migrated",
      );
    },

    registerAdderCheck(check) {
      adderChecks.push(check);
    },
  };
  return service;
}
