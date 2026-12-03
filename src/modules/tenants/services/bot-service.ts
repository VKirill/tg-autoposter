import { randomUUID } from "node:crypto";

import type { Api } from "grammy";
import type { BotFullInfo } from "grammy/types";

import type { SecretBox } from "../../../infrastructure/crypto/index.js";
import type { Database, DbOrTx } from "../../../infrastructure/db/index.js";
import type { I18n } from "../../../infrastructure/i18n/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  botIdFromToken,
  describeTelegramError,
  isBotTokenFormat,
  isTokenRejected,
  type ApiFactory,
  type BotRecordView,
  type BotRegistry,
  type BotRuntimeControl,
} from "../../../infrastructure/telegram/index.js";
import {
  err,
  ok,
  systemClock,
  type Clock,
  DomainError,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import { canTransition, checkTransition, type BotStatus } from "../models/bot.js";
import { tenantsErrors } from "../models/errors.js";
import { botRepository, type BotPatch } from "../repositories/bot-repository.js";
import { instanceSettingsRepository } from "../repositories/instance-settings-repository.js";
import { tenantRepository } from "../repositories/tenant-repository.js";
import { INSTANCE_SETTING_KEYS, type BotRow } from "../schema.js";
import { invalidateWebhookSecretCache } from "./bot-credentials.js";
import { applyBotCommands, registerUpdates, type UpdatesTarget } from "./bot-registration.js";

export type BotTarget =
  | { readonly kind: "existing"; readonly tenantId: string }
  | { readonly kind: "owner"; readonly telegramUserId: number };

export interface BotView extends BotRecordView {
  readonly status: BotStatus;
  readonly tokenUpdatedAt: Date;
  readonly lastError: string | null;
  readonly lastErrorAt: Date | null;
  readonly webhookUrlSet: string | null;
}

export interface BotLifecycleHooks {
  onActivated(record: BotRecordView): Promise<void>;
  onDeactivated(botId: string): Promise<void>;
}

export interface BotService {
  connectBotByToken(
    target: BotTarget,
    token: string,
    kind: "managed" | "token",
  ): Promise<Result<BotView, DomainError>>;
  rotateToken(
    tenant: TenantContext,
    botId: string,
    newToken: string,
  ): Promise<Result<BotView, DomainError>>;
  rotateManagedToken(tenant: TenantContext, botId: string): Promise<Result<BotView, DomainError>>;
  refreshManagedToken(
    botId: string,
    mode: "fetch" | "replace",
  ): Promise<Result<{ bot: BotView; unchanged: boolean }, DomainError>>;
  disconnectBot(tenant: TenantContext, botId: string): Promise<Result<void, DomainError>>;
  markRevoked(botId: string): Promise<void>;
  /** System: a managed bot changed owner in Telegram; the bot stops working here. */
  disableForOwnerChange(botId: string): Promise<void>;
  /** System. */
  getBotByTelegramId(telegramBotId: number): Promise<BotView | null>;
  /** System: status and error fields from the webhook health check. */
  applyHealth(botId: string, update: BotHealthUpdate): Promise<void>;
  /** Instance admin: disable one non-primary bot everywhere. */
  disableBot(botId: string, actorId: number): Promise<BotView>;
  /** Instance admin: enable one disabled bot and restore its updates. */
  enableBot(botId: string, actorId: number): Promise<BotView>;
  /** Instance admin: disable/enable a tenant; bot rows keep their own status. */
  setTenantStatus(
    tenantId: string,
    status: "active" | "disabled",
    actorId: number,
  ): Promise<{ bots: number }>;
  /** Runtime control only: an API object even while the bot is administratively disabled. */
  getApiForRuntime(botId: string): Promise<Api | null>;
  /** Runtime control only: re-register webhook updates and store the new secret hash. */
  registerRuntimeUpdates(botId: string): Promise<void>;
  getBot(tenantId: string, botId: string): Promise<BotView | null>;
  getBotSystem(botId: string): Promise<BotView | null>;
  listTenantBots(tenantId: string): Promise<readonly BotView[]>;
  /** Bots with status `active` or `error`, all pages. */
  listActiveBotIds(): Promise<readonly string[]>;
}

export interface BotHealthUpdate {
  readonly status?: "active" | "error";
  readonly lastError?: string | null;
  readonly lastErrorAt?: Date | null;
}

export interface BotServiceDeps {
  readonly db: Database;
  readonly updates: UpdatesTarget;
  readonly secretBox: SecretBox;
  readonly apiFactory: ApiFactory;
  readonly registry: BotRegistry;
  readonly i18n: I18n;
  readonly invalidateAccess?: (tenantId: string) => void;
  readonly hooks?: BotLifecycleHooks;
  /** Lazy because the runtime control is built after the tenants module. */
  readonly runtime?: () => BotRuntimeControl | undefined;
  readonly logger: Logger;
  readonly clock?: Clock;
}

const ACTIVE_PAGE_SIZE = 500;
const BOT_TELEGRAM_ID_CONSTRAINT = "bots_telegram_bot_id_uq";

export function toBotView(row: BotRow): BotView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    telegramBotId: row.telegramBotId,
    username: row.username,
    kind: row.kind,
    status: row.status,
    tokenUpdatedAt: row.tokenUpdatedAt,
    lastError: row.lastError,
    lastErrorAt: row.lastErrorAt,
    webhookUrlSet: row.webhookUrlSet,
  };
}

function recordOf(row: BotRow): BotRecordView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    telegramBotId: row.telegramBotId,
    username: row.username,
    kind: row.kind,
  };
}

/** Postgres error fields, also when Drizzle wraps the driver error in `cause`. */
function postgresError(error: unknown): { code?: string; constraint?: string } {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (typeof candidate.code === "string") {
      return {
        code: candidate.code,
        ...(typeof candidate.constraint_name === "string"
          ? { constraint: candidate.constraint_name }
          : {}),
      };
    }
    current = candidate.cause;
  }
  return {};
}

/** Bots always have a username; the id is only a defensive fallback. */
function botUsername(me: BotFullInfo): string {
  return me.username ?? String(me.id);
}

const MANAGE_ROLES = new Set(["owner", "admin"]);

/** The only writer of bot tokens: connect, rotate, refresh, disconnect, revoke. */
export function createBotService(deps: BotServiceDeps): BotService {
  const { db, secretBox, apiFactory, registry, i18n } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.logger.child({ component: "bot-service" });
  const hooks = deps.hooks;

  function rejected(
    error: DomainError,
    extra: Record<string, unknown> = {},
  ): Result<never, DomainError> {
    log.warn({ code: error.code, ...extra }, "bot connect rejected");
    return err(error);
  }

  /** `getMe` with a candidate token; a 401 becomes `bot_token_rejected`. */
  async function fetchMe(api: Api): Promise<Result<BotFullInfo, DomainError>> {
    try {
      return ok(await api.getMe());
    } catch (error) {
      if (isTokenRejected(error)) return err(tenantsErrors.tokenRejected());
      throw error;
    }
  }

  async function register(
    api: Api,
    botId: string,
  ): Promise<
    Result<{ webhookSecretHash: string | null; webhookUrlSet: string | null }, DomainError>
  > {
    try {
      return ok(await registerUpdates(api, botId, deps.updates));
    } catch (error) {
      log.warn(
        { botId, mode: deps.updates.mode, telegram: describeTelegramError(error) },
        "bot updates registration failed",
      );
      return err(tenantsErrors.webhookFailed());
    }
  }

  async function primaryApi(): Promise<Api | null> {
    const primaryBotId = await instanceSettingsRepository.get<string>(
      db,
      INSTANCE_SETTING_KEYS.primaryBotId,
    );
    if (!primaryBotId) return null;
    return registry.getApi(primaryBotId);
  }

  async function afterActivation(row: BotRow, api: Api): Promise<void> {
    await applyBotCommands(api, i18n, log.child({ botId: row.id }));
    registry.invalidate(row.id);
    invalidateWebhookSecretCache(row.id);
    await hooks?.onActivated(recordOf(row));
  }

  /**
   * Stores a verified new token for an existing bot, re-registers updates and
   * reactivates the bot. `me` must already match `row.telegramBotId`.
   */
  async function applyNewToken(
    row: BotRow,
    api: Api,
    token: string,
    me: BotFullInfo,
  ): Promise<Result<BotView, DomainError>> {
    const registration = await register(api, row.id);
    if (!registration.ok) return registration;
    const patch: BotPatch = {
      encryptedToken: secretBox.encrypt(token),
      tokenUpdatedAt: clock.now(),
      botInfo: me,
      username: botUsername(me),
      ...registration.value,
      status: "active",
      lastError: null,
      lastErrorAt: null,
    };
    await botRepository.update(db, row.id, patch);
    const updated: BotRow = { ...row, ...patch } as BotRow;
    await afterActivation(updated, api);
    return ok(toBotView(updated));
  }

  async function verifyTokenFor(
    row: BotRow,
    token: string,
  ): Promise<Result<{ api: Api; me: BotFullInfo }, DomainError>> {
    if (!isBotTokenFormat(token)) return err(tenantsErrors.tokenFormat());
    const api = apiFactory.createApi(token, log.child({ botId: row.id }));
    const me = await fetchMe(api);
    if (!me.ok) return me;
    if (me.value.id !== row.telegramBotId) {
      return err(tenantsErrors.tokenMismatch({ username: row.username }));
    }
    return ok({ api, me: me.value });
  }

  async function tenantBotForManage(
    tenant: TenantContext,
    botId: string,
  ): Promise<Result<BotRow, DomainError>> {
    const row = await botRepository.findByIdForTenant(db, tenant.tenantId, botId);
    if (!row) return err(tenantsErrors.botNotFound());
    if (!MANAGE_ROLES.has(tenant.role)) return err(tenantsErrors.forbidden());
    return ok(row);
  }

  async function primaryBotId(dbOrTx: DbOrTx): Promise<string | null> {
    return instanceSettingsRepository.get<string>(dbOrTx, INSTANCE_SETTING_KEYS.primaryBotId);
  }

  function forbiddenPrimary(): DomainError {
    return new DomainError("primary_bot_forbidden", "admin-cannot-disable-primary");
  }

  async function runtimeControl(): Promise<BotRuntimeControl | undefined> {
    return deps.runtime?.();
  }

  async function detachAfterCommit(row: BotRow): Promise<void> {
    const runtime = await runtimeControl();
    if (!runtime) return;
    try {
      await runtime.detach(row.id);
    } catch (error) {
      log.warn({ botId: row.id, err: error }, "bot detach failed");
    }
  }

  async function attachAfterCommit(row: BotRow): Promise<void> {
    const runtime = await runtimeControl();
    if (!runtime) return;
    try {
      await runtime.attach(row.id);
    } catch (error) {
      await botRepository.update(db, row.id, {
        status: "error",
        lastError: "attach_failed",
        lastErrorAt: clock.now(),
      });
      registry.invalidate(row.id);
      log.error({ botId: row.id, err: error }, "bot attach failed");
      throw error;
    }
  }

  async function apiRegardlessOfStatus(row: BotRow): Promise<Api | null> {
    try {
      return apiFactory.createApi(
        secretBox.decrypt(row.encryptedToken),
        log.child({ botId: row.id }),
      );
    } catch (error) {
      log.warn({ botId: row.id, err: error }, "runtime api unavailable");
      return null;
    }
  }

  return {
    async connectBotByToken(target, token, kind) {
      if (!isBotTokenFormat(token)) return rejected(tenantsErrors.tokenFormat());

      const api = apiFactory.createApi(token, log);
      const me = await fetchMe(api);
      if (!me.ok) return rejected(me.error);
      const telegramBotId = me.value.id;
      if (telegramBotId !== botIdFromToken(token)) {
        return rejected(tenantsErrors.tokenRejected(), { telegramBotId });
      }

      const resolvedTenantId =
        target.kind === "existing"
          ? target.tenantId
          : ((await tenantRepository.findByOwner(db, target.telegramUserId))?.id ?? null);

      const existing = await botRepository.findByTelegramBotId(db, telegramBotId);
      if (existing && (existing.status !== "revoked" || existing.tenantId !== resolvedTenantId)) {
        return rejected(tenantsErrors.alreadyConnected({ username: botUsername(me.value) }), {
          telegramBotId,
        });
      }

      const botId = existing?.id ?? randomUUID();
      const registration = await register(api, botId);
      if (!registration.ok) return rejected(registration.error, { telegramBotId });

      const fields = {
        encryptedToken: secretBox.encrypt(token),
        tokenUpdatedAt: clock.now(),
        botInfo: me.value,
        username: botUsername(me.value),
        ...registration.value,
        status: "active" as const,
        lastError: null,
        lastErrorAt: null,
      };

      let row: BotRow;
      try {
        row = await db.transaction(async (tx) => {
          let tenantId = resolvedTenantId;
          if (!tenantId) {
            const ownerId = target.kind === "owner" ? target.telegramUserId : null;
            const tenant = await tenantRepository.insert(tx, { ownerTelegramUserId: ownerId });
            if (ownerId !== null)
              await tenantRepository.upsertUser(tx, tenant.id, ownerId, "owner");
            tenantId = tenant.id;
            log.info({ tenantId }, "tenant created");
          }
          if (existing) {
            await botRepository.update(tx, existing.id, fields);
            return { ...existing, ...fields };
          }
          return botRepository.insert(tx, { id: botId, tenantId, telegramBotId, kind, ...fields });
        });
      } catch (error) {
        const pg = postgresError(error);
        if (pg.code === "23505" && pg.constraint === BOT_TELEGRAM_ID_CONSTRAINT) {
          await api
            .deleteWebhook({ drop_pending_updates: false })
            .catch((cleanupError: unknown) => {
              log.warn(
                { botId, telegram: describeTelegramError(cleanupError) },
                "webhook not deleted",
              );
            });
          return rejected(tenantsErrors.alreadyConnected({ username: botUsername(me.value) }), {
            telegramBotId,
          });
        }
        throw error;
      }

      deps.invalidateAccess?.(row.tenantId);
      await afterActivation(row, api);
      log.info(
        { tenantId: row.tenantId, botId: row.id, kind: row.kind, telegramBotId },
        "bot connected",
      );
      return ok(toBotView(row));
    },

    async rotateToken(tenant, botId, newToken) {
      const found = await tenantBotForManage(tenant, botId);
      if (!found.ok) return found;
      const row = found.value;
      if (row.kind === "primary") return err(tenantsErrors.primaryRotation());

      const verified = await verifyTokenFor(row, newToken);
      if (!verified.ok) {
        log.warn(
          { code: verified.error.code, tenantId: row.tenantId, botId },
          "bot token rotation rejected",
        );
        return verified;
      }
      const result = await applyNewToken(row, verified.value.api, newToken, verified.value.me);
      if (result.ok) log.info({ tenantId: row.tenantId, botId }, "bot token rotated");
      return result;
    },

    async rotateManagedToken(tenant, botId) {
      const found = await tenantBotForManage(tenant, botId);
      if (!found.ok) return found;
      const row = found.value;
      if (row.kind !== "managed") return err(tenantsErrors.notManaged());

      const primary = await primaryApi();
      if (!primary) return err(tenantsErrors.primaryUnavailable());
      const token = await primary.replaceManagedBotToken(row.telegramBotId);
      const verified = await verifyTokenFor(row, token);
      if (!verified.ok) return verified;
      const result = await applyNewToken(row, verified.value.api, token, verified.value.me);
      if (result.ok) log.info({ tenantId: row.tenantId, botId }, "bot token rotated");
      return result;
    },

    async refreshManagedToken(botId, mode) {
      const row = await botRepository.findById(db, botId);
      if (!row) return err(tenantsErrors.botNotFound());
      if (row.kind !== "managed") return err(tenantsErrors.notManaged());

      const primary = await primaryApi();
      if (!primary) return err(tenantsErrors.primaryUnavailable());
      const token =
        mode === "fetch"
          ? await primary.getManagedBotToken(row.telegramBotId)
          : await primary.replaceManagedBotToken(row.telegramBotId);

      let stored: string | null;
      try {
        stored = secretBox.decrypt(row.encryptedToken);
      } catch {
        stored = null;
      }
      if (stored === token) {
        log.debug({ tenantId: row.tenantId, botId, mode }, "managed bot token unchanged");
        return ok({ bot: toBotView(row), unchanged: true });
      }

      const verified = await verifyTokenFor(row, token);
      if (!verified.ok) return verified;
      const result = await applyNewToken(row, verified.value.api, token, verified.value.me);
      if (!result.ok) return result;
      log.info({ tenantId: row.tenantId, botId, mode }, "managed bot token refreshed");
      return ok({ bot: result.value, unchanged: false });
    },

    async disconnectBot(tenant, botId) {
      const found = await tenantBotForManage(tenant, botId);
      if (!found.ok) return found;
      const row = found.value;
      if (row.kind === "primary") return err(tenantsErrors.forbidden());
      const transition = checkTransition(row.status, "disabled");
      if (!transition.ok) return transition;

      try {
        const api = apiFactory.createApi(
          secretBox.decrypt(row.encryptedToken),
          log.child({ botId }),
        );
        await api.deleteWebhook({ drop_pending_updates: false });
      } catch (error) {
        log.warn(
          { tenantId: row.tenantId, botId, telegram: describeTelegramError(error) },
          "webhook not deleted",
        );
      }

      await botRepository.update(db, botId, { status: "disabled" });
      registry.invalidate(botId);
      invalidateWebhookSecretCache(botId);
      await hooks?.onDeactivated(botId);
      log.info({ tenantId: row.tenantId, botId }, "bot disconnected");
      return ok(undefined);
    },

    async markRevoked(botId) {
      const row = await botRepository.findById(db, botId);
      if (!row) return;
      if (!canTransition(row.status, "revoked")) {
        log.debug({ botId, status: row.status }, "bot not marked revoked");
        return;
      }
      await botRepository.update(db, botId, {
        status: "revoked",
        lastError: "token_revoked",
        lastErrorAt: clock.now(),
      });
      registry.invalidate(botId);
      invalidateWebhookSecretCache(botId);
      await hooks?.onDeactivated(botId);
      log.warn({ tenantId: row.tenantId, botId }, "bot token revoked");
    },

    async disableForOwnerChange(botId) {
      const row = await botRepository.findById(db, botId);
      if (!row || !canTransition(row.status, "disabled")) return;
      await botRepository.update(db, botId, {
        status: "disabled",
        lastError: "owner_changed",
        lastErrorAt: clock.now(),
      });
      registry.invalidate(botId);
      invalidateWebhookSecretCache(botId);
      await hooks?.onDeactivated(botId);
      log.info({ tenantId: row.tenantId, botId }, "bot disabled after owner change");
    },

    async applyHealth(botId, update) {
      const row = await botRepository.findById(db, botId);
      if (!row) return;
      if (
        update.status &&
        update.status !== row.status &&
        !canTransition(row.status, update.status)
      ) {
        log.debug({ botId, from: row.status, to: update.status }, "health update skipped");
        return;
      }
      await botRepository.update(db, botId, update);
      if (update.status && update.status !== row.status) {
        log.info(
          { tenantId: row.tenantId, botId, status: update.status },
          "bot health status changed",
        );
      }
    },

    async disableBot(botId, actorId) {
      const updated = await db.transaction(async (tx) => {
        const row = await botRepository.findById(tx, botId);
        if (!row) throw tenantsErrors.botNotFound();
        if (row.kind === "primary" || (await primaryBotId(tx)) === row.id) throw forbiddenPrimary();
        await botRepository.update(tx, botId, { status: "disabled" });
        return { ...row, status: "disabled" as const };
      });
      log.info({ adminId: actorId, botId, tenantId: updated.tenantId }, "bot disabled by admin");
      await detachAfterCommit(updated);
      return toBotView(updated);
    },

    async enableBot(botId, actorId) {
      const updated = await db.transaction(async (tx) => {
        const row = await botRepository.findById(tx, botId);
        if (!row) throw tenantsErrors.botNotFound();
        if (row.kind === "primary" || (await primaryBotId(tx)) === row.id) throw forbiddenPrimary();
        await botRepository.update(tx, botId, {
          status: "active",
          lastError: null,
          lastErrorAt: null,
        });
        return {
          ...row,
          status: "active" as const,
          lastError: null,
          lastErrorAt: null,
        };
      });
      try {
        await attachAfterCommit(updated);
      } catch (error) {
        throw new DomainError("bot_attach_failed", "admin-action-failed", {}, { cause: error });
      }
      log.info({ adminId: actorId, botId, tenantId: updated.tenantId }, "bot enabled by admin");
      return toBotView(updated);
    },

    async setTenantStatus(tenantId, status, actorId) {
      const result = await db.transaction(async (tx) => {
        const tenant = await tenantRepository.findById(tx, tenantId);
        if (!tenant) throw new DomainError("tenant_not_found", "common-error-not-found");
        const instanceTenantId = await instanceSettingsRepository.get<string>(
          tx,
          INSTANCE_SETTING_KEYS.instanceTenantId,
        );
        if (tenantId === instanceTenantId) throw forbiddenPrimary();
        await tenantRepository.setStatus(tx, tenantId, status);
        const rows = await botRepository.listByTenant(tx, tenantId);
        return { rows, tenant };
      });
      const affected = result.rows.filter(
        (row) => row.status === "active" || row.status === "error",
      );
      if (status === "disabled") {
        for (const row of affected) await detachAfterCommit(row);
        log.info({ adminId: actorId, tenantId, bots: affected.length }, "tenant disabled by admin");
      } else {
        const failures: unknown[] = [];
        for (const row of affected) {
          try {
            await attachAfterCommit(row);
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length > 0) {
          throw new DomainError(
            "bot_attach_failed",
            "admin-action-failed",
            {},
            { cause: failures[0] },
          );
        }
        log.info({ adminId: actorId, tenantId, bots: affected.length }, "tenant enabled by admin");
      }
      return { bots: affected.length };
    },

    async getApiForRuntime(botId) {
      const row = await botRepository.findById(db, botId);
      return row ? apiRegardlessOfStatus(row) : null;
    },

    async registerRuntimeUpdates(botId) {
      const row = await botRepository.findById(db, botId);
      if (!row) throw tenantsErrors.botNotFound();
      const api = await apiRegardlessOfStatus(row);
      if (!api) throw new Error("bot token unavailable");
      const registration = await registerUpdates(api, botId, deps.updates);
      await botRepository.update(db, botId, registration);
    },

    async getBotByTelegramId(telegramBotId) {
      const row = await botRepository.findByTelegramBotId(db, telegramBotId);
      return row ? toBotView(row) : null;
    },

    async getBot(tenantId, botId) {
      const row = await botRepository.findByIdForTenant(db, tenantId, botId);
      return row ? toBotView(row) : null;
    },

    async getBotSystem(botId) {
      const row = await botRepository.findById(db, botId);
      return row ? toBotView(row) : null;
    },

    async listTenantBots(tenantId) {
      return (await botRepository.listByTenant(db, tenantId)).map(toBotView);
    },

    async listActiveBotIds() {
      const ids: string[] = [];
      let afterId: string | undefined;
      for (;;) {
        const page = await botRepository.listIdsByStatus(db, ["active", "error"], {
          ...(afterId ? { afterId } : {}),
          limit: ACTIVE_PAGE_SIZE,
        });
        ids.push(...page);
        if (page.length < ACTIVE_PAGE_SIZE) return ids;
        afterId = page[page.length - 1];
      }
    },
  };
}
