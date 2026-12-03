import type { Queue } from "bullmq";

import type { Logger } from "../../../infrastructure/logger/index.js";
import { scheduleJob } from "../../../infrastructure/queue/index.js";
import type { TenantsModule } from "../../tenants/index.js";
import type { AnnouncementRepository } from "../repositories/announcement-repository.js";
import type { AnnouncementRow } from "../schema.js";

export interface AnnouncementJobData {
  readonly announcementId: string;
}

export interface AnnouncementServiceDeps {
  readonly repo: AnnouncementRepository;
  readonly tenants: TenantsModule;
  readonly notificationsQueue: Queue;
  readonly logger: Logger;
}

/** Creates, starts and cancels owner announcements. Sending itself is the queue job. */
export function createAnnouncementService(deps: AnnouncementServiceDeps) {
  const log = deps.logger.child({ component: "announcements" });
  return {
    get(id: string) {
      return deps.repo.get(id);
    },

    async setProgressMessage(id: string, chatId: number, messageId: number): Promise<void> {
      await deps.repo.setProgressMessage(id, chatId, messageId);
    },

    async create(adminId: number, chatId: number, messageId: number): Promise<AnnouncementRow> {
      const row = await deps.repo.create({
        adminId,
        sourceChatId: chatId,
        sourceMessageId: messageId,
        progressChatId: chatId,
      });
      log.info({ announcementId: row.id, adminId }, "announcement created");
      return row;
    },

    async start(id: string): Promise<{ total: number }> {
      const total = await deps.tenants.instanceQueries.countOwners();
      await deps.repo.start(id, total);
      await scheduleJob(
        deps.notificationsQueue,
        "announcement-send",
        { announcementId: id },
        {
          jobId: `announcement-${id}`,
          delayMs: 0,
        },
      );
      log.info({ announcementId: id, total }, "announcement sending started");
      return { total };
    },

    cancel(id: string) {
      return deps.repo.cancel(id);
    },
  };
}

export type AnnouncementService = ReturnType<typeof createAnnouncementService>;
