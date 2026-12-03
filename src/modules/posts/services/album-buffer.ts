import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import type { Logger } from "../../../infrastructure/logger/index.js";
import { scheduleJob } from "../../../infrastructure/queue/index.js";
import { tenantLogContext, type TenantContext, type TenantRole } from "../../../shared/index.js";
import { toMessageSnapshot, type IncomingMessageLike } from "../models/post-content.js";

export const ALBUM_FLUSH_JOB = "album-flush";
/** Albums arrive as separate updates; wait this long after the last part. */
export const ALBUM_DEBOUNCE_MS = 1500;
const ALBUM_TTL_MS = 120_000;
const ALBUM_DONE_TTL_S = 120;

export interface AlbumFlushJobData {
  readonly tenantId: string;
  readonly botId: string;
  readonly chatId: number;
  readonly mediaGroupId: string;
  readonly actorTelegramId: number;
  readonly role: TenantRole;
}

export const albumKey = (botId: string, chatId: number, mediaGroupId: string) =>
  `posts:album:${botId}:${chatId}:${mediaGroupId}`;
export const albumDoneKey = (botId: string, chatId: number, mediaGroupId: string) =>
  `posts:album-done:${botId}:${chatId}:${mediaGroupId}`;

export interface AlbumBuffer {
  /** Buffers one album part and (re)schedules the debounced flush. */
  add(tenant: TenantContext, chatId: number, message: IncomingMessageLike): Promise<void>;
  /** Takes every buffered part atomically; an empty list means another flush took them. */
  drain(botId: string, chatId: number, mediaGroupId: string): Promise<IncomingMessageLike[]>;
  /** Post id of an album that was already flushed (for late parts). */
  flushedPostId(botId: string, chatId: number, mediaGroupId: string): Promise<string | null>;
  markFlushed(botId: string, chatId: number, mediaGroupId: string, postId: string): Promise<void>;
}

export interface AlbumBufferDeps {
  readonly redis: Redis;
  readonly queue: Queue;
  readonly logger: Logger;
}

/**
 * Redis list per album. The list holds captions only transiently: it is not a
 * job payload and is never logged.
 */
export function createAlbumBuffer(deps: AlbumBufferDeps): AlbumBuffer {
  const { redis, queue } = deps;
  const log = deps.logger.child({ component: "album-buffer" });

  return {
    async add(tenant, chatId, message) {
      const mediaGroupId = message.media_group_id;
      if (!mediaGroupId) throw new Error("album part without media_group_id");
      const key = albumKey(tenant.botId, chatId, mediaGroupId);
      const [, sizeResult] =
        (await redis
          .multi()
          .rpush(key, JSON.stringify(toMessageSnapshot(message)))
          .llen(key)
          .pexpire(key, ALBUM_TTL_MS)
          .exec()) ?? [];
      const size = Number(sizeResult?.[1] ?? 0);
      log.debug({ ...tenantLogContext(tenant), mediaGroupId, size }, "album part buffered");

      const data: AlbumFlushJobData = {
        tenantId: tenant.tenantId,
        botId: tenant.botId,
        chatId,
        mediaGroupId,
        actorTelegramId: tenant.actorTelegramId,
        role: tenant.role,
      };
      const jobId = `album-flush-${tenant.botId}-${chatId}-${mediaGroupId}`;
      const first = await scheduleJob(queue, ALBUM_FLUSH_JOB, data, {
        jobId,
        delayMs: ALBUM_DEBOUNCE_MS,
      });
      if (first.status === "active") {
        log.warn({ mediaGroupId }, "album item arrived during flush");
        await scheduleJob(queue, ALBUM_FLUSH_JOB, data, {
          jobId: `${jobId}-late`,
          delayMs: ALBUM_DEBOUNCE_MS,
        });
      }
    },

    async drain(botId, chatId, mediaGroupId) {
      const key = albumKey(botId, chatId, mediaGroupId);
      const [rangeResult] = (await redis.multi().lrange(key, 0, -1).del(key).exec()) ?? [];
      const items = (rangeResult?.[1] ?? []) as string[];
      return items.map((item) => JSON.parse(item) as IncomingMessageLike);
    },

    async flushedPostId(botId, chatId, mediaGroupId) {
      return redis.get(albumDoneKey(botId, chatId, mediaGroupId));
    },

    async markFlushed(botId, chatId, mediaGroupId, postId) {
      await redis.set(albumDoneKey(botId, chatId, mediaGroupId), postId, "EX", ALBUM_DONE_TTL_S);
    },
  };
}
