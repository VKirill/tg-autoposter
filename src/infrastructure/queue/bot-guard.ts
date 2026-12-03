import { UnrecoverableError, type Processor } from "bullmq";

import type { Logger } from "../logger/index.js";
import { BotUnavailableError } from "../telegram/errors.js";

/**
 * Turns a disabled/unavailable bot into a permanent job failure. BullMQ does
 * not retry `UnrecoverableError`, so old jobs of a stopped bot end quietly.
 */
export function withBotGuard(processor: Processor, logger: Logger): Processor {
  return async (job, token) => {
    try {
      return await processor(job, token);
    } catch (error) {
      if (!(error instanceof BotUnavailableError)) throw error;
      logger.info(
        { queue: job.queueName, jobId: job.id, jobName: job.name, botId: error.botId },
        "job skipped: bot unavailable",
      );
      throw new UnrecoverableError("bot_unavailable");
    }
  };
}
