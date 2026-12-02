import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSecretBox, parseEncryptionKey } from "../src/infrastructure/crypto/index.js";
import type { Database } from "../src/infrastructure/db/index.js";
import { createI18n, LOCALES_DIR, type I18n } from "../src/infrastructure/i18n/index.js";
import { createLogger, type Logger } from "../src/infrastructure/logger/index.js";
import {
  createApiFactory,
  createBotRegistry,
  type BotRegistry,
} from "../src/infrastructure/telegram/index.js";
import {
  createBotCredentialsProvider,
  createWebhookSecretVerifier,
  type InstanceService,
  type PrimaryAccess,
  type UpdatesTarget,
} from "../src/modules/tenants/index.js";
import { tenantRepository } from "../src/modules/tenants/repositories/tenant-repository.js";
import { createInstanceService } from "../src/modules/tenants/services/instance-service.js";
import { TEST_ENCRYPTION_KEY } from "./setup/services.js";
import { startFakeBotApi, type FakeBot, type FakeBotApi } from "./support/fake-bot-api.js";
import { createTestDatabase, type TestDatabase } from "./support/test-database.js";

const WEBHOOK: UpdatesTarget = { mode: "webhook", publicBaseUrl: "https://tg.test" };
const POLLING: UpdatesTarget = { mode: "polling" };
const A = 9_100_000_001;
const B = 9_100_000_002;
const C = 9_100_000_003;

const secretBox = createSecretBox({ key: parseEncryptionKey(TEST_ENCRYPTION_KEY) });
let lines: Record<string, unknown>[] = [];
const logger: Logger = createLogger({
  level: "debug",
  version: "test",
  destination: { write: (chunk: string) => void lines.push(JSON.parse(chunk)) },
});
let i18n: I18n;
let fake: FakeBotApi;
let testDb: TestDatabase;
let primary: FakeBot;

beforeAll(async () => {
  i18n = await createI18n({ localesDir: LOCALES_DIR, defaultLocale: "en", logger });
});

beforeEach(async () => {
  lines = [];
  fake = await startFakeBotApi();
  testDb = await createTestDatabase(logger);
  primary = fake.addBot({ username: "primary_bot", canManageBots: true });
});

afterEach(async () => {
  await fake.close();
  await testDb.drop();
});

interface InstanceOptions {
  readonly updates?: UpdatesTarget;
  readonly hostedMode?: boolean;
  readonly adminIds?: readonly number[];
  readonly botToken?: string | undefined;
  readonly db?: Database;
}

function instance(options: InstanceOptions = {}): InstanceService {
  const db = options.db ?? testDb.handle.db;
  const apiFactory = createApiFactory({
    apiRoot: fake.url,
    maxRetryAttempts: 0,
    maxDelaySeconds: 1,
  });
  const registry: BotRegistry = createBotRegistry({
    provider: createBotCredentialsProvider({ db, secretBox, logger }),
    apiFactory,
    logger,
  });
  return createInstanceService({
    db,
    config: {
      hostedMode: options.hostedMode ?? false,
      updates: options.updates ?? WEBHOOK,
      botToken: "botToken" in options ? options.botToken : primary.token,
      adminTelegramIds: options.adminIds ?? [],
    },
    secretBox,
    apiFactory,
    registry,
    i18n,
    logger,
  });
}

function warnings(msg: string): number {
  return lines.filter((line) => line.level === "warn" && line.msg === msg).length;
}

describe("ensurePrimaryBot in webhook mode", () => {
  it("registers once and re-registers only when the base URL changes", async () => {
    const view = await instance().ensurePrimaryBot();
    expect(view?.kind).toBe("primary");
    const id = view?.id ?? "";
    const hooks = fake.calls({ method: "setWebhook", botId: primary.id });
    expect(hooks).toHaveLength(1);
    expect(String(hooks[0]?.params.url)).toMatch(new RegExp(`^https://tg\\.test/webhook/${id}/`));
    expect(fake.calls({ method: "setMyCommands", botId: primary.id })).toHaveLength(2);
    const oldSecret = fake.webhookOf(primary.id)?.secretToken ?? "";

    fake.clearCalls();
    const again = await instance().ensurePrimaryBot();
    expect(again?.id).toBe(id);
    expect(fake.calls({ method: "setWebhook" })).toHaveLength(0);

    await instance({
      updates: { mode: "webhook", publicBaseUrl: "https://tg2.test" },
    }).ensurePrimaryBot();
    expect(fake.calls({ method: "setWebhook" })).toHaveLength(1);
    expect(fake.webhookOf(primary.id)?.url.startsWith(`https://tg2.test/webhook/${id}/`)).toBe(
      true,
    );
    const verifier = createWebhookSecretVerifier({ db: testDb.handle.db });
    expect(await verifier.verify(id, oldSecret)).toBe(false);
  });

  it("re-registers when the stored token differs from BOT_TOKEN", async () => {
    await instance().ensurePrimaryBot();
    const newToken = fake.issueNewToken(primary.id);
    fake.clearCalls();
    await instance({ botToken: newToken }).ensurePrimaryBot();
    expect(fake.calls({ method: "setWebhook" })).toHaveLength(1);
  });
});

describe("ensurePrimaryBot in polling mode", () => {
  it("deletes the webhook only when one was set before", async () => {
    await instance({ updates: POLLING }).ensurePrimaryBot();
    expect(fake.calls({ method: "deleteWebhook" })).toHaveLength(0);

    await instance({ updates: WEBHOOK }).ensurePrimaryBot();
    fake.clearCalls();
    await instance({ updates: POLLING }).ensurePrimaryBot();
    expect(fake.calls({ method: "deleteWebhook" })).toHaveLength(1);
    expect(fake.webhookOf(primary.id)).toBeUndefined();
  });
});

describe("hosted mode", () => {
  it("enables managed bots and warns without admins", async () => {
    await instance({ hostedMode: true }).ensurePrimaryBot();
    const settings = fake.calls({ method: "setMySettings", botId: primary.id });
    expect(settings[0]?.params.can_manage_bots).toBe(true);
    expect(warnings("hosted mode without admins")).toBe(1);
  });

  it("keeps starting when setMySettings fails", async () => {
    fake.injectError({
      method: "setMySettings",
      botId: primary.id,
      errorCode: 400,
      description: "Bad Request: not allowed",
    });
    await expect(
      instance({ hostedMode: true, adminIds: [A] }).ensurePrimaryBot(),
    ).resolves.not.toBeNull();
    expect(warnings("managed bots not enabled for primary bot")).toBe(1);
    expect(warnings("hosted mode without admins")).toBe(0);
  });
});

describe("startup failures", () => {
  it("without BOT_TOKEN returns null and never touches the database", async () => {
    const db = new Proxy(
      {},
      {
        get() {
          throw new Error("database must not be used");
        },
      },
    ) as Database;
    await expect(instance({ botToken: undefined, db }).ensurePrimaryBot()).resolves.toBeNull();
    expect(warnings("primary bot disabled: BOT_TOKEN not set")).toBe(1);
  });

  it("rejects a revoked BOT_TOKEN", async () => {
    fake.revokeToken(primary.token);
    await expect(instance().ensurePrimaryBot()).rejects.toThrow(/rejected/);
  });
});

describe("instance admins and ownership", () => {
  it("syncAdmins follows ADMIN_TELEGRAM_IDS", async () => {
    await instance({ adminIds: [A, B] }).ensurePrimaryBot();
    await instance({ adminIds: [A, B] }).syncAdmins();
    const tenantId = (await instance().getInstanceTenantId()) ?? "";
    const db = testDb.handle.db;
    expect(await tenantRepository.findUserRole(db, tenantId, A)).toBe("owner");
    expect(await tenantRepository.findUserRole(db, tenantId, B)).toBe("admin");

    await instance({ adminIds: [B] }).syncAdmins();
    expect(await tenantRepository.findUserRole(db, tenantId, A)).toBeNull();
    expect(await tenantRepository.findUserRole(db, tenantId, B)).toBe("owner");
    expect((await tenantRepository.findById(db, tenantId))?.ownerTelegramUserId).toBe(B);
  });

  it("lets exactly one of two concurrent users claim a fresh instance", async () => {
    const service = instance();
    await service.ensurePrimaryBot();
    const results = await Promise.all([service.claimOwnership(A), service.claimOwnership(B)]);
    expect(results.filter((result) => result === "claimed")).toHaveLength(1);
    expect(results.filter((result) => result === "denied")).toHaveLength(1);
    expect(warnings("instance owner claimed")).toBe(1);
  });

  it("never allows a claim in hosted mode", async () => {
    const service = instance({ hostedMode: true });
    await service.ensurePrimaryBot();
    expect(await service.claimOwnership(A)).toBe("denied");
  });
});

describe("resolvePrimaryAccess combinations", () => {
  async function access(options: InstanceOptions, userId: number): Promise<PrimaryAccess> {
    const service = instance(options);
    await service.ensurePrimaryBot();
    return service.resolvePrimaryAccess(userId);
  }

  describe.each([
    ["webhook", WEBHOOK],
    ["polling", POLLING],
  ])("self-hosted, %s", (_name, updates) => {
    it("row 1: listed admin → admin", async () => {
      expect(await access({ updates, adminIds: [A] }, A)).toBe("admin");
    });
    it("row 2: not listed → private", async () => {
      expect(await access({ updates, adminIds: [A] }, B)).toBe("private");
    });
    it("row 3: no admins → first user claims, then stays admin", async () => {
      expect(await access({ updates }, A)).toBe("claimed_now");
      expect(await instance({ updates }).resolvePrimaryAccess(A)).toBe("admin");
      expect(await instance({ updates }).isInstanceAdmin(A)).toBe(true);
    });
    it("row 4: no admins, claimed by someone else → private", async () => {
      expect(await access({ updates }, A)).toBe("claimed_now");
      expect(await instance({ updates }).resolvePrimaryAccess(C)).toBe("private");
      expect(await instance({ updates }).isInstanceAdmin(C)).toBe(false);
    });
  });

  it("row 5: hosted, listed admin → admin", async () => {
    expect(await access({ hostedMode: true, adminIds: [A] }, A)).toBe("admin");
  });
  it("row 6: hosted, not listed → onboarding", async () => {
    expect(await access({ hostedMode: true, adminIds: [A] }, B)).toBe("onboarding");
  });
  it("row 7: hosted, no admins → onboarding, nobody claims", async () => {
    expect(await access({ hostedMode: true }, B)).toBe("onboarding");
    expect(await instance({ hostedMode: true }).isInstanceAdmin(B)).toBe(false);
  });
});
