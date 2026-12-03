import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { createLogger } from "../logger/index.js";
import { createDeepSeekClient } from "./deepseek-client.js";
import { LlmError, type LlmRequest } from "./llm-client.js";

interface RecordedRequest {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

type Responder = (
  call: number,
  respond: (status: number, body?: unknown, delayMs?: number) => void,
) => void;

const logger = createLogger({
  level: "silent",
  version: "test",
  destination: { write: () => undefined },
});

const BASE_REQUEST: LlmRequest = {
  system: "system rules",
  user: "user input",
  maxTokens: 100,
  json: false,
  userId: "tenant-1",
  temperature: 0.3,
};

function completionBody(content: string) {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model: "deepseek-flash",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  };
}

async function fakeOpenAi(responder: Responder) {
  const requests: RecordedRequest[] = [];
  let calls = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      calls += 1;
      requests.push({
        path: req.url ?? "",
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
      });
      const respond = (status: number, body: unknown = {}, delayMs = 0) => {
        const write = () => {
          if (res.destroyed) return;
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (delayMs > 0) setTimeout(write, delayMs).unref();
        else write();
      };
      responder(calls, respond);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, requests, calls: () => calls, url: `http://127.0.0.1:${port}` };
}

const servers: Server[] = [];

async function start(responder: Responder) {
  const fake = await fakeOpenAi(responder);
  servers.push(fake.server);
  return fake;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

function clientFor(url: string, timeoutMs?: number) {
  return createDeepSeekClient({
    apiKey: "test-key",
    baseUrl: url,
    model: "deepseek-flash",
    logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

describe("createDeepSeekClient", () => {
  it("sends the DeepSeek extras and response_format only in JSON mode", async () => {
    const fake = await start((call, respond) =>
      respond(200, completionBody(call === 1 ? "plain" : '{"ok":true}')),
    );
    const client = clientFor(fake.url);

    await client.complete(BASE_REQUEST);
    await client.complete({ ...BASE_REQUEST, json: true });

    expect(fake.calls()).toBe(2);
    const [plain, json] = fake.requests;
    expect(plain?.path).toBe("/chat/completions");
    expect(plain?.body).toMatchObject({
      model: "deepseek-flash",
      user_id: "tenant-1",
      max_tokens: 100,
      temperature: 0.3,
      thinking: { type: "disabled" },
    });
    expect(plain?.body).not.toHaveProperty("response_format");
    expect(json?.body.response_format).toEqual({ type: "json_object" });
    expect(Array.isArray(plain?.body.messages)).toBe(true);
  });

  it("retries one blank answer and returns usage and duration", async () => {
    const fake = await start((call, respond) =>
      respond(200, completionBody(call === 1 ? "   " : "ready")),
    );
    const result = await clientFor(fake.url).complete(BASE_REQUEST);

    expect(fake.calls()).toBe(2);
    expect(result).toMatchObject({
      text: "ready",
      promptTokens: 11,
      completionTokens: 7,
      model: "deepseek-flash",
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("fails with llm_invalid_output after two blank answers", async () => {
    const fake = await start((_call, respond) => respond(200, completionBody("  ")));
    const error = await clientFor(fake.url)
      .complete(BASE_REQUEST)
      .catch((cause: unknown) => cause);

    expect(fake.calls()).toBe(2);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).code).toBe("llm_invalid_output");
  });

  it("retries invalid JSON once in JSON mode", async () => {
    const fake = await start((call, respond) =>
      respond(200, completionBody(call === 1 ? "not json" : '{"headlines":[]}')),
    );
    const result = await clientFor(fake.url).complete({ ...BASE_REQUEST, json: true });

    expect(fake.calls()).toBe(2);
    expect(result.text).toBe('{"headlines":[]}');
  });

  it("maps 429 to llm_rate_limited without a retry", async () => {
    const fake = await start((_call, respond) =>
      respond(429, { error: { message: "busy", type: "rate_limit" } }),
    );
    const error = await clientFor(fake.url)
      .complete(BASE_REQUEST)
      .catch((cause: unknown) => cause);

    expect(fake.calls()).toBe(1);
    expect((error as LlmError).code).toBe("llm_rate_limited");
  });

  it("maps 500 to llm_unavailable without a retry", async () => {
    const fake = await start((_call, respond) => respond(500, { error: { message: "down" } }));
    const error = await clientFor(fake.url)
      .complete(BASE_REQUEST)
      .catch((cause: unknown) => cause);

    expect(fake.calls()).toBe(1);
    expect((error as LlmError).code).toBe("llm_unavailable");
  });

  it("maps a client timeout to llm_timeout", async () => {
    const fake = await start((_call, respond) => respond(200, completionBody("late"), 200));
    const error = await clientFor(fake.url, 50)
      .complete(BASE_REQUEST)
      .catch((cause: unknown) => cause);

    expect((error as LlmError).code).toBe("llm_timeout");
  });
});
