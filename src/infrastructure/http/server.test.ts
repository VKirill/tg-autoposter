import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { DomainError } from "../../shared/index.js";
import { createLogger } from "../logger/index.js";
import { createHttpServer, domainErrorStatus } from "./server.js";

function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(JSON.parse(chunk) as Record<string, unknown>);
    },
  };
  return { logger: createLogger({ level: "debug", version: "test", destination }), lines };
}

let server: FastifyInstance | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

function buildServer() {
  const { logger, lines } = captureLogger();
  const app = createHttpServer({
    logger,
    version: "test",
    exposeErrorDetails: false,
    readinessChecks: [],
  });
  app.get<{ Params: { code: string } }>("/boom/:code", async (request) => {
    throw new DomainError(request.params.code, "common-error-generic", { userId: 42 });
  });
  app.get("/crash", async () => {
    throw new Error("unexpected");
  });
  app.get("/ip", async (request) => ({ ip: request.ip }));
  server = app;
  return { app, lines };
}

describe("domainErrorStatus", () => {
  it("maps code suffixes to HTTP statuses", () => {
    expect(domainErrorStatus("post_not_found")).toBe(404);
    expect(domainErrorStatus("channel_forbidden")).toBe(403);
    expect(domainErrorStatus("bot_token_invalid_format")).toBe(400);
  });
});

describe("http error handler", () => {
  it("returns 404 with the code and message key for *_not_found", async () => {
    const { app } = buildServer();
    const response = await app.inject({ method: "GET", url: "/boom/post_not_found" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toStrictEqual({
      error: "post_not_found",
      messageKey: "common-error-generic",
    });
  });

  it("returns 403 for *_forbidden and 400 otherwise", async () => {
    const { app } = buildServer();
    expect((await app.inject({ method: "GET", url: "/boom/channel_forbidden" })).statusCode).toBe(
      403,
    );
    const invalid = await app.inject({ method: "GET", url: "/boom/bot_token_invalid_format" });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ error: "bot_token_invalid_format" });
  });

  it("logs DomainError as a WARN without params", async () => {
    const { app, lines } = buildServer();
    await app.inject({ method: "GET", url: "/boom/post_not_found" });
    const rejected = lines.find((line) => line.msg === "request rejected");
    expect(rejected).toMatchObject({ level: "warn", statusCode: 404, code: "post_not_found" });
    expect(JSON.stringify(lines)).not.toContain('"userId"');
  });

  it("keeps plain errors as 500 internal_error", async () => {
    const { app } = buildServer();
    const response = await app.inject({ method: "GET", url: "/crash" });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toStrictEqual({ error: "internal_error" });
  });
});

describe("trusted proxies", () => {
  it("uses X-Forwarded-For from a Docker bridge proxy", async () => {
    const { app } = buildServer();
    const response = await app.inject({
      method: "GET",
      url: "/ip",
      remoteAddress: "172.18.0.1",
      headers: { "x-forwarded-for": "203.0.113.7" },
    });
    expect(response.json()).toStrictEqual({ ip: "203.0.113.7" });
  });

  it("ignores X-Forwarded-For from a public address", async () => {
    const { app } = buildServer();
    const response = await app.inject({
      method: "GET",
      url: "/ip",
      remoteAddress: "203.0.113.9",
      headers: { "x-forwarded-for": "198.51.100.1" },
    });
    expect(response.json()).toStrictEqual({ ip: "203.0.113.9" });
  });
});
