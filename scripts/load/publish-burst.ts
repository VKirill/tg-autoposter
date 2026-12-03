import { and, count as drizzleCount, desc, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import type { Database } from "../../src/infrastructure/db/index.js";
import {
  channels,
  notes,
  posts as postsTable,
  tenantCounters,
} from "../../src/infrastructure/db/schema.js";
import {
  QUEUE_NAMES,
  createQueue,
  jobIdFor,
  scheduleJob,
} from "../../src/infrastructure/queue/index.js";
import type { PostContentJson } from "../../src/modules/posts/index.js";
import type { FakeBotApiFastStats } from "../../test/support/fake-bot-api.js";
import type { LoadBot } from "./seed.js";

export interface BurstResult {
  readonly posts: number;
  readonly published: number;
  readonly failed: number;
  readonly unknown: number;
  readonly publishedWithinS: number;
  readonly sends: number;
  readonly duplicateSends: number;
}

export interface BurstOptions {
  readonly bots: readonly LoadBot[];
  readonly posts: number;
  readonly db: Database;
  readonly redis: Redis;
  readonly fakeApi: {
    fastStats(): FakeBotApiFastStats | Promise<FakeBotApiFastStats>;
  };
  readonly onProgress?: (published: number, total: number) => void;
}

interface PlannedPost {
  readonly bot: LoadBot;
  readonly tenantId: string;
  readonly noteNumber: number;
  readonly postNumber: number;
  readonly sequence: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function content(sequence: number): PostContentJson {
  return {
    version: 1,
    text: `load post ${sequence}`,
    entities: [],
    media: [],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
  };
}

async function reserveNumbers(
  db: Database,
  tenantId: string,
  kind: "note" | "post",
  amount: number,
): Promise<{ start: number; end: number }> {
  const [row] = await db
    .insert(tenantCounters)
    .values({ tenantId, kind, value: amount })
    .onConflictDoUpdate({
      target: [tenantCounters.tenantId, tenantCounters.kind],
      set: { value: sql`${tenantCounters.value} + ${amount}` },
    })
    .returning({ value: tenantCounters.value });
  if (!row) throw new Error("tenant counter returned no row");
  return { start: row.value - amount + 1, end: row.value };
}

async function waitForQueuesIdle(
  queues: readonly { getJobCounts(...types: string[]): Promise<Record<string, number>> }[],
): Promise<void> {
  const deadline = Date.now() + 5 * 60_000;
  for (;;) {
    const counts = await Promise.all(queues.map((queue) => queue.getJobCounts("wait", "active")));
    const busy = counts.reduce(
      (total, entry) => total + (entry.wait ?? 0) + (entry.active ?? 0),
      0,
    );
    if (busy === 0) return;
    if (Date.now() >= deadline) throw new Error("queues did not become idle within 5 minutes");
    await sleep(2_000);
  }
}

function nextBurstTime(): Date {
  const now = Date.now();
  const nextMinute = Math.ceil(now / 60_000) * 60_000;
  return new Date(nextMinute + 60_000);
}

async function countByStatus(db: Database, publishAt: Date) {
  const rows = await db
    .select({ status: postsTable.status, count: drizzleCount() })
    .from(postsTable)
    .where(eq(postsTable.publishAt, publishAt))
    .groupBy(postsTable.status);
  return new Map(rows.map((row) => [row.status, Number(row.count)]));
}

/**
 * Creates one burst of posts due at the same minute, schedules their BullMQ
 * jobs and measures how long the worker needs to publish every one exactly once.
 */
export async function burst(options: BurstOptions): Promise<BurstResult> {
  if (options.bots.length === 0) throw new Error("publish burst needs at least one bot");
  if (!Number.isInteger(options.posts) || options.posts < 1) {
    throw new Error("post count must be a positive integer");
  }

  const queues = Object.values(QUEUE_NAMES).map((name) => createQueue(name, options.redis));
  const publishQueue = createQueue(QUEUE_NAMES.publish, options.redis);
  const allQueues = [...queues, publishQueue];
  const baseline = await options.fakeApi.fastStats();

  try {
    await waitForQueuesIdle(queues);

    const publishAt = nextBurstTime();
    const channelRows = await options.db
      .select()
      .from(channels)
      .where(
        inArray(
          channels.id,
          options.bots.map((bot) => bot.channelId),
        ),
      );
    const channelById = new Map(channelRows.map((row) => [row.id, row]));

    const baseCount = Math.floor(options.posts / options.bots.length);
    const remainder = options.posts % options.bots.length;
    const planned: PlannedPost[] = [];
    let sequence = 0;

    for (let start = 0; start < options.bots.length; start += 50) {
      const chunk = options.bots.slice(start, start + 50);
      const reservations = await Promise.all(
        chunk.map(async (bot, offset) => {
          const amount = baseCount + (start + offset < remainder ? 1 : 0);
          const channel = channelById.get(bot.channelId);
          if (!channel) throw new Error("publish burst could not resolve a channel");
          if (amount === 0)
            return { bot, tenantId: channel.tenantId, amount, notes: null, posts: null };
          const [noteNumbers, postNumbers] = await Promise.all([
            reserveNumbers(options.db, channel.tenantId, "note", amount),
            reserveNumbers(options.db, channel.tenantId, "post", amount),
          ]);
          return {
            bot,
            tenantId: channel.tenantId,
            amount,
            notes: noteNumbers,
            posts: postNumbers,
          };
        }),
      );
      for (const entry of reservations) {
        for (let index = 0; index < entry.amount; index += 1) {
          if (!entry.notes || !entry.posts) throw new Error("missing number reservation");
          planned.push({
            bot: entry.bot,
            tenantId: entry.tenantId,
            noteNumber: entry.notes.start + index,
            postNumber: entry.posts.start + index,
            sequence,
          });
          sequence += 1;
        }
      }
    }

    for (let start = 0; start < planned.length; start += 500) {
      const batch = planned.slice(start, start + 500);
      const noteRows = await options.db
        .insert(notes)
        .values(
          batch.map((plan) => ({
            tenantId: plan.tenantId,
            number: plan.noteNumber,
            kind: "draft" as const,
            title: `load post ${plan.sequence}`,
            content: content(plan.sequence),
            source: "telegram" as const,
            createdBy: plan.bot.ownerId,
          })),
        )
        .returning({ id: notes.id, tenantId: notes.tenantId, number: notes.number });
      const noteByKey = new Map(noteRows.map((row) => [`${row.tenantId}:${row.number}`, row.id]));

      const insertedPosts = await options.db
        .insert(postsTable)
        .values(
          batch.map((plan) => {
            const noteId = noteByKey.get(`${plan.tenantId}:${plan.noteNumber}`);
            if (!noteId) throw new Error("note insert did not return its id");
            return {
              tenantId: plan.tenantId,
              number: plan.postNumber,
              noteId,
              channelId: plan.bot.channelId,
              kind: "regular" as const,
              status: "scheduled" as const,
              publishAt,
              options: {
                pin: false,
                unpinAfterMinutes: null,
                deleteAfterMinutes: null,
                silent: false,
                protect: false,
                templateEnabled: false,
              },
              editorTelegramUserId: plan.bot.ownerId,
            };
          }),
        )
        .returning({
          id: postsTable.id,
          tenantId: postsTable.tenantId,
          number: postsTable.number,
        });

      for (let jobStart = 0; jobStart < insertedPosts.length; jobStart += 100) {
        await Promise.all(
          insertedPosts.slice(jobStart, jobStart + 100).map((post) =>
            scheduleJob(
              publishQueue,
              "publish",
              { postId: post.id },
              {
                jobId: jobIdFor("publish", post.id),
                delayMs: publishAt.getTime() - Date.now(),
              },
            ),
          ),
        );
      }
    }

    const deadline = publishAt.getTime() + 10 * 60_000;
    let counts = await countByStatus(options.db, publishAt);
    for (;;) {
      const published = counts.get("published") ?? 0;
      options.onProgress?.(published, options.posts);
      if (published === options.posts) break;
      if (Date.now() >= deadline) break;
      await sleep(5_000);
      counts = await countByStatus(options.db, publishAt);
    }

    const published = counts.get("published") ?? 0;
    let publishedWithinS = Math.max(0, Math.ceil((Date.now() - publishAt.getTime()) / 1000));
    if (published === options.posts) {
      const [latest] = await options.db
        .select({ publishedAt: postsTable.publishedAt })
        .from(postsTable)
        .where(and(eq(postsTable.publishAt, publishAt), eq(postsTable.status, "published")))
        .orderBy(desc(postsTable.publishedAt))
        .limit(1);
      if (latest?.publishedAt) {
        publishedWithinS = Math.max(
          0,
          Math.ceil((latest.publishedAt.getTime() - publishAt.getTime()) / 1000),
        );
      }
    }

    const fast = await options.fakeApi.fastStats();
    return {
      posts: options.posts,
      published,
      failed: counts.get("failed") ?? 0,
      unknown: counts.get("unknown") ?? 0,
      publishedWithinS,
      sends: Math.max(0, fast.sends - baseline.sends),
      duplicateSends: Math.max(0, fast.duplicateSends - baseline.duplicateSends),
    };
  } finally {
    await Promise.allSettled(allQueues.map((queue) => queue.close()));
  }
}
