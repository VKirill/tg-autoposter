import { createHash } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSecretBox,
  parseEncryptionKey,
  verifyWebhookSecret,
  type SecretBox,
} from "../src/infrastructure/crypto/index.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  ALLOWED_UPDATES,
  createApiFactory,
  createBotRegistry,
  type ApiFactory,
  type BotRegistry,
} from "../src/infrastructure/telegram/index.js";
import type { TenantContext } from "../src/shared/index.js";
import {
  createBotCredentialsProvider,
  createWebhookSecretVerifier,
  type BotLifecycleHooks,
  type BotService,
  type UpdatesTarget,
} from "../src/modules/tenants/index.js";
import { botRepository } from "../src/modules/tenants/repositories/bot-repository.js";
import { instanceSettingsRepository } from "../src/modules/tenants/repositories/instance-settings-repository.js";
import { tenantRepository } from "../src/modules/tenants/repositories/tenant-repository.js";
import { INSTANCE_SETTING_KEYS } from "../src/modules/tenants/schema.js";
import { createBotService } from "../src/modules/tenants/services/bot-service.js";
import { TEST_ENCRYPTION_KEY } from "./setup/services.js";
import { startFakeBotApi, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";

const WEBHOOK: UpdatesTarget = { mode: "webhook", publicBaseUrl: "https://tg.test" };
const POLLING: UpdatesTarget = { mode: "polling" };

/** Every log line of this file, to prove no token or secret is ever written. */
const logLines: string[] = [];
const logger: Logger = createLogger({
  level: "debug",
  version: "test",
  destination: { write: (chunk: string) => void logLines.push(chunk) },
});
/** Tokens and secrets that appeared during the file; checked against the logs at the end. */
const secrets = new Set<string>();

let testDb: TestDatabase;
let fake: FakeBotApi;
let secretBox: SecretBox;
let i18n: I18n;
let apiFactory: ApiFactory;
let registry: BotRegistry;
let invalidate: ReturnType<typeof vi.spyOn>;
let hooks: { onActivated: ReturnType<typeof vi.fn>; onDeactivated: ReturnType<typeof vi.fn> };
let nextUserId = 8_000_000_000;

function service(updates: UpdatesTarget = WEBHOOK): BotService {
  return createBotService({
    db: testDb.handle.db,
    updates,
    secretBox,
    apiFactory,
    registry,
    i18n,
    hooks: hooks as unknown as BotLifecycleHooks,
    logger,
  });
}

function newUser(): number {
  nextUserId += 1;
  return nextUserId;
}

function addBot(username: string, extra: { managerBotId?: number; canManageBots?: boolean } = {}) {
  const bot = fake.addBot({ username, ...extra });
  secrets.add(bot.token);
  return bot;
}

function ctx(tenantId: string, botId: string, role: TenantContext["role"]): TenantContext {
  return { tenantId, botId, actorTelegramId: 1, role };
}

async function rowOf(botId: string) {
  const row = await botRepository.findById(testDb.handle.db, botId);
  if (!row) throw new Error("bot row missing");
  return row;
}

beforeAll(async () => {
  testDb = await createTestDatabase(logger);
  fake = await startFakeBotApi();
  secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
  apiFactory = createApiFactory({ apiRoot: fake.url, maxRetryAttempts: 0, maxDelaySeconds: 1 });
  registry = createBotRegistry({
    provider: createBotCredentialsProvider({ db: testDb.handle.db, secretBox, logger }),
    apiFactory,
    logger,
  });
});

afterAll(async () => {
  await fake?.close();
  await testDb?.drop();
});

beforeEach(() => {
  invalidate?.mockRestore();
  invalidate = vi.spyOn(registry, "invalidate");
  hooks = { onActivated: vi.fn(async () => {}), onDeactivated: vi.fn(async () => {}) };
});

describe("connectBotByToken", () => {
  it("webhook target creates the tenant, owner row and an encrypted bot", async () => {
    const owner = newUser();
    const bot = addBot("hook_bot");
    const result = await service().connectBotByToken(
      { kind: "owner", telegramUserId: owner },
      bot.token,
      "token",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const view = result.value;

    const tenant = await tenantRepository.findByOwner(testDb.handle.db, owner);
    expect(tenant?.id).toBe(view.tenantId);
    expect(await tenantRepository.findUserRole(testDb.handle.db, view.tenantId, owner)).toBe(
      "owner",
    );

    const row = await rowOf(view.id);
    expect(row.encryptedToken).not.toContain(bot.token);
    expect(secretBox.decrypt(row.encryptedToken)).toBe(bot.token);
    expect(row).toMatchObject({
      status: "active",
      kind: "token",
      webhookUrlSet: "https://tg.test",
    });

    const webhook = fake.webhookOf(bot.id);
    const secret = webhook?.secretToken ?? "";
    secrets.add(secret);
    expect(webhook?.url).toBe(`https://tg.test/webhook/${view.id}/${secret}`);
    expect(createHash("sha256").update(secret).digest("hex")).toBe(row.webhookSecretHash);
    expect(webhook?.allowedUpdates).toEqual([...ALLOWED_UPDATES]);
    const setWebhook = fake.calls({ method: "setWebhook", botId: bot.id });
    expect(setWebhook[0]?.params.drop_pending_updates).toBe(false);
    expect(fake.calls({ method: "setMyCommands", botId: bot.id })).toHaveLength(2);
    expect(invalidate).toHaveBeenCalledWith(view.id);
  });

  it("polling target deletes the webhook and calls onActivated", async () => {
    const bot = addBot("poll_bot");
    const result = await service(POLLING).connectBotByToken(
      { kind: "owner", telegramUserId: newUser() },
      bot.token,
      "managed",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fake.calls({ method: "deleteWebhook", botId: bot.id })).toHaveLength(1);
    expect((await rowOf(result.value.id)).webhookSecretHash).toBeNull();
    expect(hooks.onActivated).toHaveBeenCalledWith(
      expect.objectContaining({ id: result.value.id, kind: "managed", username: "poll_bot" }),
    );
  });

  it("rejects bad formats, revoked tokens and duplicates; revives a revoked bot", async () => {
    const owner = newUser();
    fake.clearCalls();
    const format = await service().connectBotByToken(
      { kind: "owner", telegramUserId: owner },
      "not-a-token",
      "token",
    );
    expect(!format.ok && format.error.code).toBe("bot_token_invalid_format");
    expect(fake.calls()).toHaveLength(0);

    const revokedBot = addBot("revoked_bot");
    fake.revokeToken(revokedBot.token);
    const rejected = await service().connectBotByToken(
      { kind: "owner", telegramUserId: owner },
      revokedBot.token,
      "token",
    );
    expect(!rejected.ok && rejected.error.code).toBe("bot_token_rejected");

    const bot = addBot("twice_bot");
    const first = await service().connectBotByToken(
      { kind: "owner", telegramUserId: owner },
      bot.token,
      "token",
    );
    expect(first.ok).toBe(true);
    const second = await service().connectBotByToken(
      { kind: "owner", telegramUserId: newUser() },
      bot.token,
      "token",
    );
    expect(!second.ok && second.error.code).toBe("bot_already_connected");
    if (!first.ok) return;

    await service().markRevoked(first.value.id);
    const fresh = fake.issueNewToken(bot.id);
    secrets.add(fresh);
    const revived = await service().connectBotByToken(
      { kind: "owner", telegramUserId: owner },
      fresh,
      "token",
    );
    expect(revived.ok && revived.value.id).toBe(first.value.id);
    expect((await rowOf(first.value.id)).status).toBe("active");
  });
});

describe("token rotation", () => {
  it("rotateToken stores the new token and replaces the webhook secret", async () => {
    const bot = addBot("rotate_bot");
    const connected = await service().connectBotByToken(
      { kind: "owner", telegramUserId: newUser() },
      bot.token,
      "token",
    );
    if (!connected.ok) throw connected.error;
    const { id, tenantId } = connected.value;
    const oldSecret = fake.webhookOf(bot.id)?.secretToken ?? "";
    const oldHash = (await rowOf(id)).webhookSecretHash;
    secrets.add(oldSecret);

    const newToken = fake.issueNewToken(bot.id);
    secrets.add(newToken);
    const rotated = await service().rotateToken(ctx(tenantId, id, "owner"), id, newToken);
    expect(rotated.ok).toBe(true);
    const row = await rowOf(id);
    secrets.add(fake.webhookOf(bot.id)?.secretToken ?? "");
    expect(secretBox.decrypt(row.encryptedToken)).toBe(newToken);
    expect(row.webhookSecretHash).not.toBe(oldHash);
    expect(await createWebhookSecretVerifier({ db: testDb.handle.db }).verify(id, oldSecret)).toBe(
      false,
    );

    const other = addBot("other_bot");
    const mismatch = await service().rotateToken(ctx(tenantId, id, "owner"), id, other.token);
    expect(!mismatch.ok && mismatch.error.code).toBe("bot_token_mismatch");

    const forbidden = await service().rotateToken(ctx(tenantId, id, "editor"), id, newToken);
    expect(!forbidden.ok && forbidden.error.code).toBe("bot_forbidden");

    const primary = await botRepository.insert(testDb.handle.db, {
      tenantId,
      telegramBotId: addBot("primary_rot_bot").id,
      username: "primary_rot_bot",
      kind: "primary",
      encryptedToken: secretBox.encrypt("x"),
      botInfo: fake.botInfo(bot.id),
    });
    const primaryResult = await service().rotateToken(
      ctx(tenantId, primary.id, "owner"),
      primary.id,
      newToken,
    );
    expect(!primaryResult.ok && primaryResult.error.code).toBe("bot_primary_rotation_forbidden");
  });

  it("rotateManagedToken replaces the token through the primary bot", async () => {
    const db = testDb.handle.db;
    const primaryFake = addBot("primary_bot", { canManageBots: true });
    const instanceTenant = await tenantRepository.insert(db, { ownerTelegramUserId: null });
    const primaryRow = await botRepository.insert(db, {
      tenantId: instanceTenant.id,
      telegramBotId: primaryFake.id,
      username: primaryFake.username,
      kind: "primary",
      encryptedToken: secretBox.encrypt(primaryFake.token),
      botInfo: fake.botInfo(primaryFake.id),
    });
    await instanceSettingsRepository.set(db, INSTANCE_SETTING_KEYS.primaryBotId, primaryRow.id);

    const managedFake = addBot("managed_bot", { managerBotId: primaryFake.id });
    const connected = await service().connectBotByToken(
      { kind: "owner", telegramUserId: newUser() },
      managedFake.token,
      "managed",
    );
    if (!connected.ok) throw connected.error;
    const { id, tenantId } = connected.value;

    fake.clearCalls();
    const rotated = await service().rotateManagedToken(ctx(tenantId, id, "owner"), id);
    expect(rotated.ok).toBe(true);
    const replaceCalls = fake.calls({ method: "replaceManagedBotToken", botId: primaryFake.id });
    expect(replaceCalls).toHaveLength(1);
    const stored = secretBox.decrypt((await rowOf(id)).encryptedToken);
    secrets.add(stored);
    expect(stored).not.toBe(managedFake.token);
    await expect(apiFactory.createApi(managedFake.token, logger).getMe()).rejects.toMatchObject({
      error_code: 401,
    });

    fake.clearCalls();
    const refreshed = await service().refreshManagedToken(id, "fetch");
    expect(refreshed.ok && refreshed.value.unchanged).toBe(true);
    expect(fake.calls({ method: "setWebhook" })).toHaveLength(0);

    const tokenBot = addBot("plain_bot");
    const plain = await service().connectBotByToken(
      { kind: "existing", tenantId },
      tokenBot.token,
      "token",
    );
    if (!plain.ok) throw plain.error;
    const notManaged = await service().rotateManagedToken(
      ctx(tenantId, plain.value.id, "owner"),
      plain.value.id,
    );
    expect(!notManaged.ok && notManaged.error.code).toBe("bot_not_managed");
  });
});

describe("disconnect and revoke", () => {
  it("disconnectBot disables the bot and hides its credentials", async () => {
    const bot = addBot("leave_bot");
    const connected = await service().connectBotByToken(
      { kind: "owner", telegramUserId: newUser() },
      bot.token,
      "token",
    );
    if (!connected.ok) throw connected.error;
    const { id, tenantId } = connected.value;
    secrets.add(fake.webhookOf(bot.id)?.secretToken ?? "");

    const result = await service().disconnectBot(ctx(tenantId, id, "admin"), id);
    expect(result.ok).toBe(true);
    expect(fake.webhookOf(bot.id)).toBeUndefined();
    expect((await rowOf(id)).status).toBe("disabled");
    expect(invalidate).toHaveBeenCalledWith(id);
    expect(hooks.onDeactivated).toHaveBeenCalledWith(id);
    const provider = createBotCredentialsProvider({ db: testDb.handle.db, secretBox, logger });
    expect(await provider.load(id)).toBeNull();
  });

  it("markRevoked flips the status and the verifier refuses the secret", async () => {
    const bot = addBot("gone_bot");
    const connected = await service().connectBotByToken(
      { kind: "owner", telegramUserId: newUser() },
      bot.token,
      "token",
    );
    if (!connected.ok) throw connected.error;
    const secret = fake.webhookOf(bot.id)?.secretToken ?? "";
    secrets.add(secret);
    const verifier = createWebhookSecretVerifier({ db: testDb.handle.db });
    expect(await verifier.verify(connected.value.id, secret)).toBe(true);

    await service().markRevoked(connected.value.id);
    const row = await rowOf(connected.value.id);
    expect(row).toMatchObject({ status: "revoked", lastError: "token_revoked" });
    expect(verifyWebhookSecret(secret, row.webhookSecretHash ?? "")).toBe(true);
    expect(await verifier.verify(connected.value.id, secret)).toBe(false);
  });

  it("never writes a token or a webhook secret to the logs", () => {
    const text = logLines.join("\n");
    expect(logLines.length).toBeGreaterThan(10);
    for (const secret of secrets) {
      if (secret) expect(text).not.toContain(secret);
    }
  });
});
