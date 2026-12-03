import type { FastifyInstance } from "fastify";

import type { Logger } from "../../../infrastructure/logger/index.js";
import type { CalendarFeedService } from "../services/calendar-feed-service.js";

export interface IcsRouteDeps {
  readonly service: CalendarFeedService;
  readonly logger: Logger;
}

/** Anonymous client-calendar feed. The random token in the path is the only capability. */
export function registerIcsRoute(server: FastifyInstance, deps: IcsRouteDeps): void {
  const log = deps.logger.child({ component: "ics-route" });
  server.get(
    "/ics/:file",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { file } = request.params as { file: string };
      const rendered = await deps.service.renderFeed(file);
      if (!rendered) {
        log.debug({ fileType: file.endsWith(".ics") ? "ics" : "other" }, "calendar feed not found");
        return reply.code(404).send({ error: "not_found" });
      }
      return reply
        .header("Content-Type", "text/calendar; charset=utf-8")
        .header("Cache-Control", "private, max-age=300")
        .header("Content-Disposition", `inline; filename="${rendered.filename}"`)
        .send(rendered.body);
    },
  );
}
