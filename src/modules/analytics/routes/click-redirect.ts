import type { FastifyInstance } from "fastify";

import type { Logger } from "../../../infrastructure/logger/index.js";
import type { ClickTrackingService } from "../services/click-tracking-service.js";

export interface ClickRedirectDeps {
  readonly clicks: Pick<ClickTrackingService, "resolveTarget" | "recordClick">;
  readonly logger: Logger;
}

const CODE = /^[0-9A-Za-z]{8}$/;

/**
 * Public click redirect: `GET /r/<code>` records the click and answers 302.
 * Rate-limited per IP by the shared plugin; never logs the target url or the client IP.
 */
export function registerClickRedirectRoute(server: FastifyInstance, deps: ClickRedirectDeps): void {
  const log = deps.logger.child({ component: "click-redirect" });
  server.get(
    "/r/:code",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      if (!CODE.test(code)) {
        return reply.code(404).send({ error: "not_found" });
      }
      const link = await deps.clicks.resolveTarget(code);
      if (!link) {
        return reply.code(404).send({ error: "not_found" });
      }
      try {
        await deps.clicks.recordClick(link.tenantId, code);
      } catch (error) {
        log.warn({ err: error, code }, "click not recorded");
      }
      return reply
        .code(302)
        .header("location", link.targetUrl)
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .send();
    },
  );
}
