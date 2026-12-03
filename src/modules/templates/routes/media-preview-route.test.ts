import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createSignedTokenCodec,
  type SignedTokenCodec,
} from "../../../infrastructure/crypto/index.js";
import { registerRateLimit } from "../../../infrastructure/http/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import { TEST_ENCRYPTION_KEY, TEST_REDIS_URL } from "../../../../test/setup/services.js";
import { registerMediaPreviewRoute } from "./media-preview-route.js";

const logger = createLogger({ level: "silent", version: "test" });
const POST_ID = "11111111-1111-4111-8111-111111111111";

describe("GET /m/:token", () => {
  let server: FastifyInstance;
  let redis: Redis;
  let codec: SignedTokenCodec;
  let mediaDir: string;

  beforeEach(async () => {
    mediaDir = await mkdtemp(path.join(tmpdir(), "tgap-media-route-"));
    await mkdir(`${mediaDir}/previews`, { recursive: true });
    await writeFile(`${mediaDir}/previews/${POST_ID}.jpg`, Buffer.from([1, 2, 3]));
    codec = createSignedTokenCodec(Buffer.from(TEST_ENCRYPTION_KEY, "base64"), "media-preview");
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys("http-rl-*");
    if (keys.length > 0) await redis.del(...keys);
    server = Fastify({ logger: false });
    await registerRateLimit(server, { redis });
    registerMediaPreviewRoute(server, { codec, mediaDir, logger });
    await server.ready();
  });

  afterEach(async () => {
    await server.close();
    redis.disconnect();
  });

  it("serves a valid signed preview as a cacheable JPEG", async () => {
    const token = codec.sign(POST_ID, new Date(Date.now() + 60_000));
    const response = await server.inject({ method: "GET", url: `/m/${token}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/jpeg");
    expect(response.headers["cache-control"]).toBe("public, max-age=86400");
    expect(response.rawPayload).toEqual(Buffer.from([1, 2, 3]));
  });

  it("answers 404 for invalid, expired and missing previews without an oracle", async () => {
    const expired = codec.sign(POST_ID, new Date(Date.now() - 60_000));
    const missing = codec.sign(
      "22222222-2222-4222-8222-222222222222",
      new Date(Date.now() + 60_000),
    );
    for (const token of ["bad-token", expired, missing]) {
      const response = await server.inject({ method: "GET", url: `/m/${token}` });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "not_found" });
    }
  });

  it("rate-limits the 121st request within one minute", async () => {
    const token = codec.sign(POST_ID, new Date(Date.now() + 60_000));
    const remoteAddress = "10.97.0.1";
    for (let index = 0; index < 120; index += 1) {
      const response = await server.inject({ method: "GET", url: `/m/${token}`, remoteAddress });
      expect(response.statusCode).toBe(200);
    }
    const limited = await server.inject({ method: "GET", url: `/m/${token}`, remoteAddress });
    expect(limited.statusCode).toBe(429);
  });
});
