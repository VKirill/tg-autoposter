import type { BotFullInfo } from "grammy/types";

import {
  SecretBoxError,
  verifyWebhookSecret,
  type SecretBox,
} from "../../../infrastructure/crypto/index.js";
import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import type {
  BotCredentialsProvider,
  WebhookSecretVerifier,
} from "../../../infrastructure/telegram/index.js";
import { botRepository } from "../repositories/bot-repository.js";
import { tenantRepository } from "../repositories/tenant-repository.js";
import type { BotRow } from "../schema.js";

/** Only active bots of active tenants may run. */
function isRunnable(row: BotRow): boolean {
  return row.status === "active";
}

async function tenantIsActive(db: Database, tenantId: string): Promise<boolean> {
  return (await tenantRepository.findById(db, tenantId))?.status === "active";
}

/** Feeds the bot registry with decrypted tokens. Tokens never reach the logs. */
export function createBotCredentialsProvider(deps: {
  readonly db: Database;
  readonly secretBox: SecretBox;
  readonly logger: Logger;
}): BotCredentialsProvider {
  const log = deps.logger.child({ component: "bot-credentials" });
  return {
    async load(botId) {
      const row = await botRepository.findById(deps.db, botId);
      if (!row || !isRunnable(row) || !(await tenantIsActive(deps.db, row.tenantId))) return null;
      let token: string;
      try {
        token = deps.secretBox.decrypt(row.encryptedToken);
      } catch (error) {
        if (error instanceof SecretBoxError) {
          log.error(
            { botId, tenantId: row.tenantId, code: error.code },
            "bot token decrypt failed",
          );
          return null;
        }
        throw error;
      }
      return {
        token,
        botInfo: row.botInfo as BotFullInfo,
        record: {
          id: row.id,
          tenantId: row.tenantId,
          telegramBotId: row.telegramBotId,
          username: row.username,
          kind: row.kind,
        },
      };
    },
  };
}

export interface CachedWebhookSecretVerifier extends WebhookSecretVerifier {
  /** Drops the cached hash after a bot token, status or webhook secret changes. */
  invalidate(botId: string): void;
}

const SECRET_CACHE_LIMIT = 2_000;
const hashes = new Map<string, string>();

/** Drops the process-local webhook secret hash after the bot row changes. */
export function invalidateWebhookSecretCache(botId: string): void {
  hashes.delete(botId);
}

/** Checks the secret in `/webhook/<botId>/<secret>` against the stored hash. */
export function createWebhookSecretVerifier(deps: {
  readonly db: Database;
}): CachedWebhookSecretVerifier {
  function remember(botId: string, hash: string): void {
    hashes.delete(botId);
    hashes.set(botId, hash);
    if (hashes.size > SECRET_CACHE_LIMIT) {
      const oldest = hashes.keys().next().value;
      if (oldest !== undefined) hashes.delete(oldest);
    }
  }

  return {
    async verify(botId, secret) {
      const cached = hashes.get(botId);
      if (cached && verifyWebhookSecret(secret, cached)) return true;
      const row = await botRepository.findById(deps.db, botId);
      if (!row || !isRunnable(row) || !row.webhookSecretHash) return false;
      if (!(await tenantIsActive(deps.db, row.tenantId))) return false;
      remember(botId, row.webhookSecretHash);
      return verifyWebhookSecret(secret, row.webhookSecretHash);
    },
    invalidate(botId) {
      hashes.delete(botId);
    },
  };
}
