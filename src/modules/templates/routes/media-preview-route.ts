import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

import type { FastifyInstance } from "fastify";

import type { SignedTokenCodec } from "../../../infrastructure/crypto/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MediaPreviewRouteDeps {
  readonly codec: SignedTokenCodec;
  readonly mediaDir: string;
  readonly logger: Logger;
}

export function registerMediaPreviewRoute(
  server: FastifyInstance,
  deps: MediaPreviewRouteDeps,
): void {
  const log = deps.logger.child({ component: "media-preview" });
  server.get(
    "/m/:token",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { token } = request.params as { token: string };
      const verified = deps.codec.verify(token, new Date());
      if (!verified.ok) {
        log.warn({ reason: verified.error }, "media preview rejected");
        return reply.code(404).send({ error: "not_found" });
      }
      const postId = verified.value;
      if (!UUID.test(postId)) {
        log.warn({ reason: "invalid" }, "media preview rejected");
        return reply.code(404).send({ error: "not_found" });
      }
      const file = `${deps.mediaDir}/previews/${postId}.jpg`;
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) {
        log.warn({ reason: "missing" }, "media preview rejected");
        return reply.code(404).send({ error: "not_found" });
      }
      log.debug({ postId, bytes: info.size }, "media preview served");
      return reply
        .header("Cache-Control", "public, max-age=86400")
        .type("image/jpeg")
        .send(createReadStream(file));
    },
  );
}
