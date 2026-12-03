import { describe, expect, it } from "vitest";

import { ConfigError, describeConfig, parseConfig } from "./env.js";

const SECRET = "Sup3rS3cretPassw0rd";
/** Fake token for tests only. */
const BOT_TOKEN = "1000001:AAEhBOweik6ad9r_QXMENQjcrGbqCr4Kxyz";

const validEnv = {
  NODE_ENV: "production",
  DATABASE_URL: `postgres://app:${SECRET}@db.internal:5432/tg_autoposter`,
  REDIS_URL: `redis://:${SECRET}@redis.internal:6379/0`,
  ENCRYPTION_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
} satisfies NodeJS.ProcessEnv;

function captureError(source: NodeJS.ProcessEnv): ConfigError {
  try {
    parseConfig(source);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected parseConfig to throw");
}

describe("parseConfig", () => {
  it("accepts a valid environment and applies defaults", () => {
    const config = parseConfig(validEnv);

    expect(config).toMatchObject({
      nodeEnv: "production",
      logLevel: "info",
      httpHost: "0.0.0.0",
      httpPort: 3000,
      appVersion: "dev",
      shutdownTimeoutMs: 10_000,
      publicBaseUrl: undefined,
    });
    expect(config.unsetOptionalKeys).toEqual([
      "PUBLIC_BASE_URL",
      "ENCRYPTION_KEY_PREVIOUS",
      "BOT_TOKEN",
      "ADMIN_TELEGRAM_IDS",
      "ALERT_CHAT_ID",
      "LLM_API_KEY",
      "GOOGLE_SERVICE_ACCOUNT_JSON",
      "TELEGRAM_API_ID",
      "TELEGRAM_API_HASH",
      "MTPROTO_SESSION",
      "SUPPORT_URL",
      "UPDATES_CHANNEL_URL",
    ]);
  });

  it("returns a frozen object", () => {
    const config = parseConfig(validEnv);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.unsetOptionalKeys)).toBe(true);
  });

  it("defaults LOG_LEVEL to debug in development and info elsewhere", () => {
    expect(parseConfig({ ...validEnv, NODE_ENV: "development" }).logLevel).toBe("debug");
    expect(parseConfig({ ...validEnv, NODE_ENV: "test" }).logLevel).toBe("info");
    expect(parseConfig({ ...validEnv, LOG_LEVEL: "warn" }).logLevel).toBe("warn");
  });

  it("coerces numbers and keeps explicit values", () => {
    const config = parseConfig({
      ...validEnv,
      HTTP_PORT: "8080",
      WEBHOOK_DATABASE_POOL_MAX: "30",
      WEBHOOK_UPDATE_PROCESSING: "inline",
      WEBHOOK_TIMING: "true",
      SHUTDOWN_TIMEOUT_MS: "2500",
      APP_VERSION: "abc123",
      PUBLIC_BASE_URL: "https://tg.example.com",
      ENCRYPTION_KEY_PREVIOUS: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
      BOT_TOKEN: BOT_TOKEN,
      ADMIN_TELEGRAM_IDS: "1",
      ALERT_CHAT_ID: "-1001234567890",
      LLM_API_KEY: "llm-test-key",
      GOOGLE_SERVICE_ACCOUNT_JSON: Buffer.from(
        JSON.stringify({
          client_email: "sheets@example.iam.gserviceaccount.com",
          private_key: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
        }),
      ).toString("base64"),
      TELEGRAM_API_ID: "123456",
      TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef",
      MTPROTO_SESSION: "1AAWZF8test-session-value",
      SUPPORT_URL: "https://t.me/support_example",
      UPDATES_CHANNEL_URL: "https://t.me/updates_example",
    });
    expect(config.httpPort).toBe(8080);
    expect(config.webhookDatabasePoolMax).toBe(30);
    expect(config.webhookUpdateProcessing).toBe("inline");
    expect(config.webhookTiming).toBe(true);
    expect(config.shutdownTimeoutMs).toBe(2500);
    expect(config.appVersion).toBe("abc123");
    expect(config.publicBaseUrl).toBe("https://tg.example.com");
    expect(config.unsetOptionalKeys).toEqual([]);
  });

  it("treats empty strings as unset", () => {
    const config = parseConfig({ ...validEnv, LOG_LEVEL: "", HTTP_PORT: "", PUBLIC_BASE_URL: "" });
    expect(config.logLevel).toBe("info");
    expect(config.httpPort).toBe(3000);
    expect(config.publicBaseUrl).toBeUndefined();
  });

  it("reports missing required keys", () => {
    const error = captureError({});
    expect(error.issues).toEqual(
      expect.arrayContaining([
        { key: "DATABASE_URL", reason: "is required" },
        { key: "REDIS_URL", reason: "is required" },
        { key: "ENCRYPTION_KEY", reason: "is required" },
      ]),
    );
  });

  it("lists every invalid key without leaking values", () => {
    const error = captureError({
      NODE_ENV: "staging",
      LOG_LEVEL: SECRET,
      DATABASE_URL: `mysql://app:${SECRET}@db/x`,
      REDIS_URL: `http://${SECRET}@redis`,
      HTTP_PORT: `${SECRET}`,
      SHUTDOWN_TIMEOUT_MS: "5",
      ENCRYPTION_KEY: SECRET,
    });

    const keys = error.issues.map((issue) => issue.key).sort();
    expect(keys).toEqual(
      [
        "DATABASE_URL",
        "ENCRYPTION_KEY",
        "HTTP_PORT",
        "LOG_LEVEL",
        "NODE_ENV",
        "REDIS_URL",
        "SHUTDOWN_TIMEOUT_MS",
      ].sort(),
    );
    expect(error.message).not.toContain(SECRET);
    expect(JSON.stringify(error.issues)).not.toContain(SECRET);
  });
});

describe("ENCRYPTION_KEY", () => {
  it("rejects a 16-byte key without echoing it", () => {
    const shortKey = "AQEBAQEBAQEBAQEBAQEBAQ==";
    const error = captureError({ ...validEnv, ENCRYPTION_KEY: shortKey });
    expect(error.issues).toEqual([
      {
        key: "ENCRYPTION_KEY",
        reason: "must be base64 of exactly 32 bytes (openssl rand -base64 32)",
      },
    ]);
    expect(error.message).not.toContain(shortKey);
  });

  it("maps both keys into the config", () => {
    const config = parseConfig(validEnv);
    expect(config.encryptionKey).toBe(validEnv.ENCRYPTION_KEY);
    expect(config.encryptionKeyPrevious).toBeUndefined();
  });
});

describe("locale and time zone", () => {
  it("defaults to ru and Europe/Moscow", () => {
    const config = parseConfig(validEnv);
    expect(config.defaultLocale).toBe("ru");
    expect(config.defaultTimezone).toBe("Europe/Moscow");
  });

  it("rejects an unknown time zone", () => {
    const error = captureError({ ...validEnv, DEFAULT_TIMEZONE: "Mars/Base" });
    expect(error.issues.map((issue) => issue.key)).toEqual(["DEFAULT_TIMEZONE"]);
  });
});

describe("BOT_SEND_RATE_PER_SECOND", () => {
  it("defaults to 25 and accepts 1..30", () => {
    expect(parseConfig(validEnv).botSendRatePerSecond).toBe(25);
    expect(parseConfig({ ...validEnv, BOT_SEND_RATE_PER_SECOND: "10" }).botSendRatePerSecond).toBe(
      10,
    );
    expect(captureError({ ...validEnv, BOT_SEND_RATE_PER_SECOND: "31" }).issues[0]?.key).toBe(
      "BOT_SEND_RATE_PER_SECOND",
    );
  });
});

describe("TELEGRAM_API_ROOT", () => {
  it("defaults to the public Bot API and accepts a Local Bot API server", () => {
    expect(parseConfig(validEnv).telegramApiRoot).toBe("https://api.telegram.org");
    expect(
      parseConfig({ ...validEnv, TELEGRAM_API_ROOT: "http://telegram-bot-api:8081" })
        .telegramApiRoot,
    ).toBe("http://telegram-bot-api:8081");
  });

  it("rejects other protocols", () => {
    expect(captureError({ ...validEnv, TELEGRAM_API_ROOT: "ftp://x" }).issues[0]?.key).toBe(
      "TELEGRAM_API_ROOT",
    );
  });
});

describe("long posts and media storage", () => {
  it("defaults rich messages off and the media dir to /data/media", () => {
    const config = parseConfig(validEnv);
    expect(config.richMessagesEnabled).toBe(false);
    expect(config.mediaDir).toBe("/data/media");
  });

  it("parses RICH_MESSAGES_ENABLED=true and rejects an unknown boolean", () => {
    expect(parseConfig({ ...validEnv, RICH_MESSAGES_ENABLED: "true" }).richMessagesEnabled).toBe(
      true,
    );
    const error = captureError({ ...validEnv, RICH_MESSAGES_ENABLED: "maybe" });
    expect(error.issues.map((issue) => issue.key)).toContain("RICH_MESSAGES_ENABLED");
  });

  it("resolves a relative MEDIA_DIR to an absolute path", () => {
    const config = parseConfig({ ...validEnv, MEDIA_DIR: ".data/media" });
    expect(config.mediaDir).toBe(`${process.cwd()}/.data/media`);
  });
});

describe("LLM settings", () => {
  it("applies DeepSeek defaults and keeps the key out of describeConfig", () => {
    const config = parseConfig(validEnv);
    expect(config.llmApiKey).toBeUndefined();
    expect(config.llmBaseUrl).toBe("https://api.deepseek.com");
    expect(config.llmModel).toBe("deepseek-flash");
    expect(config.llmDailyLimit).toBe(30);
    expect(describeConfig(config).llm).toBe(false);

    const configured = parseConfig({ ...validEnv, LLM_API_KEY: "llm-test-key" });
    expect(configured.llmApiKey).toBe("llm-test-key");
    expect(describeConfig(configured).llm).toBe(true);
    expect(JSON.stringify(describeConfig(configured))).not.toContain("llm-test-key");
  });

  it("rejects LLM_DAILY_LIMIT=0 with the key name", () => {
    const error = captureError({ ...validEnv, LLM_DAILY_LIMIT: "0" });
    expect(error.issues.map((issue) => issue.key)).toContain("LLM_DAILY_LIMIT");
  });

  it("treats a blank LLM_API_KEY as unset and reports it as an optional key", () => {
    const config = parseConfig({ ...validEnv, LLM_API_KEY: "  " });
    expect(config.llmApiKey).toBeUndefined();
    expect(config.unsetOptionalKeys).toContain("LLM_API_KEY");
  });
});

describe("GOOGLE_SERVICE_ACCOUNT_JSON", () => {
  const serviceAccount = {
    client_email: "sheets@project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\ntest-key\n-----END PRIVATE KEY-----\n",
  };
  const encoded = Buffer.from(JSON.stringify(serviceAccount), "utf8").toString("base64");

  it("parses a valid base64 service account", () => {
    const config = parseConfig({ ...validEnv, GOOGLE_SERVICE_ACCOUNT_JSON: encoded });
    expect(config.googleServiceAccount).toEqual({
      clientEmail: serviceAccount.client_email,
      privateKey: serviceAccount.private_key,
    });
    expect(describeConfig(config).googleSheets).toBe(true);
  });

  it("rejects non-base64 input without echoing it", () => {
    const bad = "not-base64-google-secret";
    const error = captureError({ ...validEnv, GOOGLE_SERVICE_ACCOUNT_JSON: bad });
    expect(error.issues.map((issue) => issue.key)).toContain("GOOGLE_SERVICE_ACCOUNT_JSON");
    expect(error.message).not.toContain(bad);
  });

  it("rejects JSON without private_key without echoing it", () => {
    const bad = Buffer.from(JSON.stringify({ client_email: serviceAccount.client_email })).toString(
      "base64",
    );
    const error = captureError({ ...validEnv, GOOGLE_SERVICE_ACCOUNT_JSON: bad });
    expect(error.issues.map((issue) => issue.key)).toContain("GOOGLE_SERVICE_ACCOUNT_JSON");
    expect(error.message).not.toContain(bad);
    expect(error.message).not.toContain(serviceAccount.client_email);
  });
});

describe("describeConfig", () => {
  it("contains only non-secret keys", () => {
    const summary = describeConfig(parseConfig(validEnv));
    expect(summary).toEqual({
      env: "production",
      port: 3000,
      version: "dev",
      logLevel: "info",
      defaultLocale: "ru",
      defaultTimezone: "Europe/Moscow",
      telegramApiRoot: "https://api.telegram.org",
      richMessagesEnabled: false,
      mediaDir: "/data/media",
      llm: false,
      googleSheets: false,
      hostedMode: false,
      updatesMode: "polling",
      adminCount: 0,
      primaryBotConfigured: false,
    });
    expect(JSON.stringify(summary)).not.toContain(SECRET);
  });

  it("never contains the bot token", () => {
    const summary = describeConfig(parseConfig({ ...validEnv, BOT_TOKEN }));
    expect(summary.primaryBotConfigured).toBe(true);
    expect(JSON.stringify(summary)).not.toContain(BOT_TOKEN);
  });
});

describe("MTProto post views", () => {
  const api = {
    TELEGRAM_API_ID: "123456",
    TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef",
    MTPROTO_SESSION: "1AAWZF8test-session-value",
  };

  it("is disabled when any key is unset and enabled when all three are set", () => {
    expect(parseConfig(validEnv).mtprotoEnabled).toBe(false);
    const config = parseConfig({ ...validEnv, ...api });
    expect(config).toMatchObject({
      telegramApiId: 123456,
      telegramApiHash: api.TELEGRAM_API_HASH,
      mtprotoSession: api.MTPROTO_SESSION,
      mtprotoEnabled: true,
    });
  });

  it("requires the api id and hash when the session is set, without leaking it", () => {
    const error = captureError({ ...validEnv, MTPROTO_SESSION: api.MTPROTO_SESSION });
    expect(error.message).toContain(
      "MTPROTO_SESSION: requires TELEGRAM_API_ID and TELEGRAM_API_HASH",
    );
    expect(error.message).not.toContain(api.MTPROTO_SESSION);
  });

  it("rejects TELEGRAM_API_ID=0", () => {
    const error = captureError({ ...validEnv, TELEGRAM_API_ID: "0" });
    expect(error.issues.map((issue) => issue.key)).toContain("TELEGRAM_API_ID");
  });

  it("never describes the MTProto secrets", () => {
    const summary = describeConfig(parseConfig({ ...validEnv, ...api }));
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(api.TELEGRAM_API_HASH);
    expect(serialized).not.toContain(api.MTPROTO_SESSION);
  });
});

describe("primary bot settings", () => {
  const webhookEnv = { ...validEnv, PUBLIC_BASE_URL: "https://tg.example.com" };

  it("parses and deduplicates ADMIN_TELEGRAM_IDS", () => {
    expect(
      parseConfig({ ...validEnv, ADMIN_TELEGRAM_IDS: " 1, 22 ,333" }).adminTelegramIds,
    ).toEqual([1, 22, 333]);
    expect(parseConfig({ ...validEnv, ADMIN_TELEGRAM_IDS: "5,5" }).adminTelegramIds).toEqual([5]);
    expect(captureError({ ...validEnv, ADMIN_TELEGRAM_IDS: "1;2" }).issues[0]).toEqual({
      key: "ADMIN_TELEGRAM_IDS",
      reason: "must be comma-separated numeric Telegram user ids",
    });
  });

  it("rejects an invalid BOT_TOKEN without echoing it", () => {
    const bad = "12345:short-secret-value";
    const error = captureError({ ...validEnv, BOT_TOKEN: bad });
    expect(error.issues).toEqual([
      { key: "BOT_TOKEN", reason: "must look like <bot id>:<secret> from @BotFather" },
    ]);
    expect(error.message).not.toContain(bad);
  });

  it("resolves UPDATES_MODE=auto from PUBLIC_BASE_URL", () => {
    expect(parseConfig(validEnv).updatesMode).toBe("polling");
    expect(parseConfig(webhookEnv).updatesMode).toBe("webhook");
    expect(parseConfig({ ...webhookEnv, UPDATES_MODE: "polling" }).updatesMode).toBe("polling");
  });

  it("requires PUBLIC_BASE_URL in webhook mode", () => {
    expect(captureError({ ...validEnv, UPDATES_MODE: "webhook" }).issues).toEqual([
      { key: "UPDATES_MODE", reason: "webhook mode requires PUBLIC_BASE_URL" },
    ]);
  });

  it("requires webhooks and BOT_TOKEN in hosted mode", () => {
    expect(captureError({ ...validEnv, HOSTED_MODE: "true", BOT_TOKEN }).issues).toEqual([
      { key: "HOSTED_MODE", reason: "hosted mode requires webhook updates (set PUBLIC_BASE_URL)" },
    ]);
    expect(captureError({ ...webhookEnv, HOSTED_MODE: "true" }).issues).toEqual([
      { key: "BOT_TOKEN", reason: "is required when HOSTED_MODE=true" },
    ]);
    const hosted = parseConfig({ ...webhookEnv, HOSTED_MODE: "true", BOT_TOKEN });
    expect(hosted).toMatchObject({ hostedMode: true, updatesMode: "webhook" });
  });

  it("requires https webhooks unless a custom Bot API server is used", () => {
    const httpEnv = { ...validEnv, PUBLIC_BASE_URL: "http://tg.example.com" };
    expect(captureError(httpEnv).issues).toEqual([
      { key: "PUBLIC_BASE_URL", reason: "must use https for Telegram webhooks" },
    ]);
    expect(
      parseConfig({ ...httpEnv, TELEGRAM_API_ROOT: "http://telegram-bot-api:8081" }).updatesMode,
    ).toBe("webhook");
  });

  it("defaults SOURCE_CODE_URL to the public repository", () => {
    expect(parseConfig(validEnv).sourceCodeUrl).toBe("https://github.com/VKirill/tg-autoposter");
  });
});

describe("help links", () => {
  it("parses optional https links and treats blanks as unset", () => {
    const config = parseConfig({
      ...validEnv,
      SUPPORT_URL: "https://t.me/support_example",
      UPDATES_CHANNEL_URL: "https://t.me/updates_example",
    });
    expect(config.supportUrl).toBe("https://t.me/support_example");
    expect(config.updatesChannelUrl).toBe("https://t.me/updates_example");

    const blank = parseConfig({ ...validEnv, SUPPORT_URL: "", UPDATES_CHANNEL_URL: "" });
    expect(blank.supportUrl).toBeUndefined();
    expect(blank.updatesChannelUrl).toBeUndefined();
    expect(blank.unsetOptionalKeys).toEqual(
      expect.arrayContaining(["SUPPORT_URL", "UPDATES_CHANNEL_URL"]),
    );
  });

  it("rejects non-https help links", () => {
    expect(captureError({ ...validEnv, SUPPORT_URL: "http://t.me/x" }).issues[0]?.key).toBe(
      "SUPPORT_URL",
    );
    expect(
      captureError({ ...validEnv, UPDATES_CHANNEL_URL: "ftp://example.com/x" }).issues[0]?.key,
    ).toBe("UPDATES_CHANNEL_URL");
  });
});

describe("ALERT_CHAT_ID", () => {
  it("parses a numeric Telegram chat id as a number", () => {
    const config = parseConfig({ ...validEnv, ALERT_CHAT_ID: "-1001234567890" });
    expect(config.alertChatId).toBe(-1001234567890);
  });

  it("rejects a non-numeric value without echoing it", () => {
    const error = captureError({ ...validEnv, ALERT_CHAT_ID: "abc" });
    expect(error.issues).toEqual([
      { key: "ALERT_CHAT_ID", reason: "must be a numeric Telegram chat id" },
    ]);
    expect(error.message).not.toContain("abc");
  });

  it("treats an empty value as unset and reports it as optional", () => {
    const config = parseConfig({ ...validEnv, ALERT_CHAT_ID: "" });
    expect(config.alertChatId).toBeUndefined();
    expect(config.unsetOptionalKeys).toContain("ALERT_CHAT_ID");
  });
});
