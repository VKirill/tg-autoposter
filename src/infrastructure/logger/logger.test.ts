import { describe, expect, it } from "vitest";

import { REDACTED, REDACT_PATHS, childLogger, createLogger, redactUrl } from "./logger.js";

const SECRET = "123456:AAE-very-secret-token";

function captureLogger(level = "debug") {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(JSON.parse(chunk) as Record<string, unknown>);
    },
  };
  const logger = createLogger({ level, version: "test-sha", destination });
  return { logger, lines };
}

describe("createLogger", () => {
  it("writes structured JSON with service, version, level label and ISO time", () => {
    const { logger, lines } = captureLogger();
    logger.info({ tenantId: "t1" }, "hello");

    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toMatchObject({
      level: "info",
      service: "tg-autoposter",
      version: "test-sha",
      tenantId: "t1",
      msg: "hello",
    });
    expect(new Date(String(line?.time)).toISOString()).toBe(line?.time);
  });

  it("respects the configured level", () => {
    const { logger, lines } = captureLogger("warn");
    logger.info("hidden");
    logger.warn("shown");
    expect(lines.map((line) => line.msg)).toEqual(["shown"]);
  });

  it("redacts every listed top-level field", () => {
    const { logger, lines } = captureLogger();
    const topLevel = REDACT_PATHS.filter((path) => /^[a-zA-Z]+$/.test(path));
    logger.info(Object.fromEntries(topLevel.map((key) => [key, SECRET])), "top-level");

    const [line] = lines;
    for (const key of topLevel) {
      expect(line?.[key], key).toBe(REDACTED);
    }
    expect(JSON.stringify(lines)).not.toContain(SECRET);
  });

  it("redacts the same fields one level deep", () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        bot: { token: SECRET, botToken: SECRET, secret: SECRET },
        post: { text: SECRET, caption: SECRET },
        user: { password: SECRET, initData: SECRET },
        order: { payment: { amount: 100 } },
        headers: { authorization: `Bearer ${SECRET}` },
        req: {
          headers: {
            authorization: `Bearer ${SECRET}`,
            "x-telegram-bot-api-secret-token": SECRET,
          },
        },
      },
      "nested",
    );

    expect(JSON.stringify(lines)).not.toContain(SECRET);
    expect(JSON.stringify(lines)).not.toContain('"amount"');
    expect(lines[0]).toMatchObject({
      bot: { token: REDACTED, botToken: REDACTED, secret: REDACTED },
      post: { text: REDACTED, caption: REDACTED },
      headers: { authorization: REDACTED },
    });
  });

  it("redacts integration secrets at the top level and one level deep", () => {
    const { logger, lines } = captureLogger();
    const keys = [
      "webhookSecret",
      "secretToken",
      "encryptedToken",
      "apiKey",
      "notionToken",
      "privateKey",
      "session",
      "serviceAccount",
      "prompt",
      "completion",
      "llmApiKey",
      "apiHash",
      "telegramApiHash",
      "mtprotoSession",
    ];
    logger.info(
      {
        ...Object.fromEntries(keys.map((key) => [key, SECRET])),
        nested: Object.fromEntries(keys.map((key) => [key, SECRET])),
      },
      "secrets",
    );
    expect(JSON.stringify(lines)).not.toContain(SECRET);
    for (const key of keys) {
      expect(lines[0]?.[key], key).toBe(REDACTED);
      expect((lines[0]?.nested as Record<string, unknown>)[key], key).toBe(REDACTED);
    }
  });

  it("redacts prompts and completions", () => {
    const { logger, lines } = captureLogger();
    logger.info({ prompt: "x", req: { completion: "y" } }, "llm");
    expect(lines[0]?.prompt).toBe(REDACTED);
    expect((lines[0]?.req as Record<string, unknown>).completion).toBe(REDACTED);
    expect(JSON.stringify(lines)).not.toContain('"x"');
    expect(JSON.stringify(lines)).not.toContain('"y"');
  });

  it("serializes errors under err", () => {
    const { logger, lines } = captureLogger();
    logger.error({ err: new Error("boom") }, "failed");
    expect(lines[0]?.err).toMatchObject({ type: "Error", message: "boom" });
  });

  it("drops Bot API request payloads from errors, also in causes", () => {
    const { logger, lines } = captureLogger();
    const post = "Secret post body";
    class GrammyError extends Error {
      readonly method = "sendMessage";
      readonly error_code = 500;
      readonly payload = { chat_id: -100, text: post, caption: post };
    }
    const outer = new Error("wrapped", { cause: new GrammyError("Call failed") });
    logger.warn({ err: new GrammyError("Call failed") }, "job failed");
    logger.warn({ err: outer }, "job failed");

    expect(JSON.stringify(lines)).not.toContain(post);
    expect(lines[0]?.err).toMatchObject({
      method: "sendMessage",
      error_code: 500,
      payload: REDACTED,
    });
  });
});

describe("childLogger", () => {
  it("binds correlation fields and drops undefined ones", () => {
    const { logger, lines } = captureLogger();
    childLogger(logger, { tenantId: "t1", botId: undefined, jobId: "j1", queue: "system" }).info(
      "child",
    );
    expect(lines[0]).toMatchObject({ tenantId: "t1", jobId: "j1", queue: "system" });
    expect(lines[0]).not.toHaveProperty("botId");
  });
});

describe("redactUrl", () => {
  it("removes query strings and webhook secrets", () => {
    expect(redactUrl("/healthz")).toBe("/healthz");
    expect(redactUrl("/readyz?verbose=1")).toBe("/readyz");
    expect(redactUrl(`/webhook/42/${SECRET}`)).toBe(`/webhook/42/${REDACTED}`);
    expect(redactUrl(`/webhook/42/${SECRET}?token=${SECRET}`)).toBe(`/webhook/42/${REDACTED}`);
    const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(redactUrl(`/webhook/${uuid}/${SECRET}?x=1`)).toBe(`/webhook/${uuid}/${REDACTED}`);
    expect(redactUrl("/m/secret-token")).toBe(`/m/${REDACTED}`);
    expect(redactUrl("/m/secret-token?download=1")).toBe(`/m/${REDACTED}`);
    const feedToken = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO";
    expect(redactUrl(`/ics/${feedToken}.ics`)).toBe(`/ics/${REDACTED}`);
    expect(redactUrl(`/ics/${feedToken}.ics?x=1`)).toBe(`/ics/${REDACTED}`);
  });
});
