import type { AddressInfo } from "node:net";

import { QueueEvents, type Job, type Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import { DateTime } from "luxon";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../src/infrastructure/db/index.js";
import { createHttpServer } from "../src/infrastructure/http/index.js";
import { registerRateLimit } from "../src/infrastructure/http/rate-limit.js";
import { MtprotoError, type MtprotoViews } from "../src/infrastructure/mtproto/index.js";
import { createLogger } from "../src/infrastructure/logger/index.js";
import {
  QUEUE_NAMES,
  closeRedis,
  createQueue,
  createRedisConnection,
} from "../src/infrastructure/queue/index.js";
import {
  adDeals,
  advertisers,
  channelMemberSnapshots,
  financeEntries,
  linkClicks,
  postStats,
  reportSubscriptions,
  trackedLinks,
} from "../src/modules/analytics/schema.js";
import { registerClickRedirectRoute } from "../src/modules/analytics/routes/click-redirect.js";
import { createClickTrackingService } from "../src/modules/analytics/services/click-tracking-service.js";
import { channels } from "../src/modules/channels/schema.js";
import type { PostView } from "../src/modules/posts/index.js";
import { posts, type PostRow } from "../src/modules/posts/schema.js";
import { createManualClock, type ManualClock } from "../src/shared/index.js";
import { captureLogs, TEST_REDIS_URL } from "./setup/services.js";
import {
  botTexts,
  connectTestChannel,
  lastButtons,
  pressButton,
  sendPrivateMessage,
  setBotMember,
} from "./support/channel-fixtures.js";
import type { FakeBotApi } from "./support/fake-bot-api.js";
import {
  createPostingFixture,
  finishJob,
  noteById,
  postById,
  textUpdate,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { callbackQuery, tgUser } from "./support/updates.js";

const ADMIN = tgUser({ id: 9_700_000_001, languageCode: "ru" });
const OWNER = tgUser({ id: 9_700_000_002, languageCode: "ru", username: "owner" });
const TARGET_URL = "https://example.com/a";
const FIXED_NOW = DateTime.fromISO("2026-11-15T09:00:00", { zone: "Europe/Moscow" }).toJSDate();
const NBSP = /[\u00a0\u202f]/g;

const norm = (value: string) => value.replace(NBSP, " ");
const trackedUrl = () => /^http:\/\/127\.0\.0\.1:\d+\/r\/[0-9A-Za-z]{8}$/;

interface QueueHandle {
  readonly queue: Queue;
  readonly events: QueueEvents;
}

function texts(fixture: PostingFixture, user = OWNER): string[] {
  return botTexts(fixture.env, fixture.bot, user).map(norm);
}

function channelCalls(fixture: PostingFixture, method?: string) {
  return fixture.fake
    .calls({ botId: fixture.bot.id })
    .filter(
      (call) =>
        Number(call.params.chat_id) === fixture.channel.telegramChatId &&
        (method === undefined || call.method === method),
    );
}

function firstKeyboardUrl(call: { readonly params: Readonly<Record<string, unknown>> }): string {
  const markup = call.params.reply_markup as
    { inline_keyboard?: { text?: string; url?: string }[][] } | undefined;
  const button = (markup?.inline_keyboard ?? []).flat().find((item) => item.url);
  return button?.url ?? "";
}

async function pauseWorkers(fixture: PostingFixture): Promise<void> {
  await Promise.all(
    fixture.posting.worker.workers.map((handle) =>
      (handle as unknown as { worker: { pause(): Promise<void> } }).worker.pause(),
    ),
  );
}

async function resumeWorkers(fixture: PostingFixture): Promise<void> {
  await Promise.all(
    fixture.posting.worker.workers.map((handle) =>
      (handle as unknown as { worker: { resume(): Promise<void> } }).worker.resume(),
    ),
  );
}

describe("analytics integration", () => {
  const lines: string[] = [];
  const logger = createLogger({
    level: "debug",
    version: "analytics-test",
    destination: { write: (chunk: string) => void lines.push(chunk.trimEnd()) },
  });
  let clock: ManualClock;
  let fixture: PostingFixture;
  let fake: FakeBotApi;
  let db: Database;
  let clickDb: Database | null = null;
  let redirectServer: Awaited<ReturnType<typeof createHttpServer>>;
  let redirectRedis: ReturnType<typeof createRedisConnection>;
  let queueRedis: ReturnType<typeof createRedisConnection>;
  let eventsRedis: ReturnType<typeof createRedisConnection>;
  let stats: QueueHandle;
  let notifications: QueueHandle;
  let maintenance: QueueHandle;
  let publicBaseUrl: string;
  let adPost: PostRow;

  const fakeViews: MtprotoViews = {
    getViews: vi.fn(),
    close: vi.fn(async () => {}),
  };

  async function makeQueueHandle(
    name: (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES],
  ): Promise<QueueHandle> {
    const queue = createQueue(name, queueRedis);
    const events = new QueueEvents(name, { connection: eventsRedis });
    await events.waitUntilReady();
    return { queue, events };
  }

  async function finish(queue: QueueHandle, jobId: string): Promise<unknown> {
    return finishJob(queue.queue, queue.events, jobId);
  }

  async function addAndFinish(queue: QueueHandle, name: string, data = {}): Promise<unknown> {
    const job = await queue.queue.add(name, data);
    return finish(queue, job.id as string);
  }

  async function send(text: string): Promise<void> {
    await sendPrivateMessage(fixture.env, fixture.bot, OWNER, text);
  }

  async function press(data: string): Promise<void> {
    await pressButton(fixture.env, fixture.bot, OWNER, data);
  }

  async function makeAdWithoutErid(post: PostRow): Promise<void> {
    await press(`ad|${post.number}|t`);
    await press("ad|0|np");
    await press("ad|0|as");
    await press("ad|0|sk");
  }

  beforeEach(() => {
    captureLogs(lines);
  });

  beforeAll(async () => {
    clock = createManualClock(FIXED_NOW.getTime());

    // Remove stale analytics jobs before workers start; startPostingApp handles the posting queues.
    const cleanupRedis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    for (const name of [
      QUEUE_NAMES.stats,
      QUEUE_NAMES.notifications,
      QUEUE_NAMES.maintenance,
      QUEUE_NAMES.audience,
      QUEUE_NAMES.system,
    ]) {
      const queue = createQueue(name, cleanupRedis);
      await queue.obliterate({ force: true });
      await queue.close();
    }
    await closeRedis(cleanupRedis);

    redirectRedis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    const redirectService = createClickTrackingService({
      get db() {
        if (!clickDb) throw new Error("click database is not ready");
        return clickDb;
      },
      logger,
      publicBaseUrl: undefined,
      templates: {
        getTemplate: () => Promise.reject(new Error("redirect service never reads templates")),
      },
      clock,
    });
    redirectServer = createHttpServer({
      logger,
      version: "analytics-test",
      exposeErrorDetails: true,
      readinessChecks: [],
    });
    await registerRateLimit(redirectServer, { redis: redirectRedis });
    registerClickRedirectRoute(redirectServer, { clicks: redirectService, logger });
    await redirectServer.listen({ host: "127.0.0.1", port: 0 });
    const address = redirectServer.server.address() as AddressInfo;
    publicBaseUrl = `http://127.0.0.1:${address.port}`;

    fixture = await createPostingFixture({
      logger,
      clock,
      owner: OWNER,
      adminId: ADMIN.id,
      username: "pomogay_test",
      discussionChatId: -1_009_600_999_999,
      config: {
        PUBLIC_BASE_URL: publicBaseUrl,
        TELEGRAM_API_ID: "123456",
        TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef",
        MTPROTO_SESSION: "integration-test-session",
      },
      overrides: { views: fakeViews },
    });
    fake = fixture.fake;
    db = fixture.db();
    clickDb = db;

    for (const profile of ["regular", "ad"] as const) {
      await fixture.templates.setTemplate(fixture.channel.id, profile, {
        buttons: [[{ text: "Сайт", url: TARGET_URL }]],
        reactions: ["👍"],
        commentsButton: true,
        trackClicks: true,
      });
    }

    queueRedis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
    eventsRedis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "worker" });
    stats = await makeQueueHandle(QUEUE_NAMES.stats);
    notifications = await makeQueueHandle(QUEUE_NAMES.notifications);
    maintenance = await makeQueueHandle(QUEUE_NAMES.maintenance);
    fake.clearCalls();
  }, 30_000);

  afterAll(async () => {
    if (fixture) await fixture.close();
    if (stats) await stats.queue.close();
    if (notifications) await notifications.queue.close();
    if (maintenance) await maintenance.queue.close();
    if (stats) await stats.events.close();
    if (notifications) await notifications.events.close();
    if (maintenance) await maintenance.events.close();
    if (queueRedis) await closeRedis(queueRedis);
    if (eventsRedis) await closeRedis(eventsRedis);
    if (redirectServer) await redirectServer.close();
    if (redirectRedis) await closeRedis(redirectRedis);
  });

  it("1. completes the ad deal flow with advertiser validation", async () => {
    const draft = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Рекламный пост"));
    await press(`ad|${draft.number}|t`);
    await send("16 500");
    await press("ad|0|an");
    await send("Ромашка");
    await send("ООО «Ромашка»");
    await send("7707083894");
    expect(texts(fixture).some((text) => text.includes("ИНН не прошёл проверку"))).toBe(true);
    await send("7707083893");
    await press("ad|0|sk");
    await send("2VtzqxYz1");

    const post = await waitFor(async () => {
      const row = await postById(db, draft.id);
      return row.kind === "ad" ? row : null;
    });
    const [deal] = await db.select().from(adDeals).where(eq(adDeals.postId, post.id));
    if (!deal) throw new Error("ad deal was not saved");
    expect(deal).toMatchObject({ priceMinor: 1_650_000, erid: "2VtzqxYz1" });
    expect(deal.advertiserId).toBeTruthy();
    const [advertiser] = await db
      .select()
      .from(advertisers)
      .where(eq(advertisers.id, deal.advertiserId as string));
    expect(advertiser).toMatchObject({
      name: "Ромашка",
      legalName: "ООО «Ромашка»",
      inn: "7707083893",
    });
    adPost = post;
  });

  it("2. appends the ad label at publish and honors the label toggle", async () => {
    await fixture.publishNow(OWNER, adPost);
    const sent = channelCalls(fixture, "sendMessage").at(-1);
    expect(norm(String(sent?.params.text ?? ""))).toMatch(
      /Реклама\. ООО «Ромашка», ИНН 7707083893\. erid: 2VtzqxYz1$/,
    );

    const unlabeledDraft = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Реклама без подписи"));
    await makeAdWithoutErid(unlabeledDraft);
    await press(`ad|${unlabeledDraft.number}|l`);
    await fixture.publishNow(OWNER, unlabeledDraft);
    const second = channelCalls(fixture, "sendMessage").at(-1);
    expect(norm(String(second?.params.text ?? ""))).not.toContain("Реклама.");
  });

  it("3. blocks scheduling and forced publishing of an ad without erid", async () => {
    await db
      .update(channels)
      .set({ settings: { requireErid: true } })
      .where(eq(channels.id, fixture.channel.id));
    const draft = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Реклама без erid"));
    await press(`ad|${draft.number}|t`);
    await press("ad|0|np");
    await press("ad|0|as");
    await send("TemporaryErid1");
    await db.update(adDeals).set({ erid: null }).where(eq(adDeals.postId, draft.id));

    await press(`p|${draft.number}|sch`);
    const tomorrow = DateTime.fromJSDate(FIXED_NOW, { zone: fixture.channel.timezone })
      .plus({ days: 1 })
      .toFormat("yyyyLLdd");
    await press(`p|${draft.number}|d.${tomorrow}`);
    await press(`p|${draft.number}|t.${tomorrow}.1100`);
    const output = [
      ...texts(fixture),
      ...fixture.fake
        .calls({ botId: fixture.bot.id, method: "answerCallbackQuery" })
        .map((call) => norm(String(call.params.text ?? ""))),
    ];
    expect(output.some((text) => text.includes("реклама без erid"))).toBe(true);

    await db
      .update(posts)
      .set({ status: "scheduled", publishAt: clock.now() })
      .where(eq(posts.id, draft.id));
    await fixture.posting.publish.add(
      "publish",
      { postId: draft.id },
      { jobId: `publish-${draft.id}` },
    );
    const result = await finishJob(
      fixture.posting.publish,
      fixture.posting.publishEvents,
      `publish-${draft.id}`,
    );
    expect(result).toMatchObject({ status: "failed", code: "ad_erid_missing" });
    const failed = await postById(db, draft.id);
    expect(failed.status).toBe("failed");
    expect(failed.lastErrorCode).toBe("ad_erid_missing");
    expect(
      channelCalls(fixture).filter(
        (call) =>
          call.method.startsWith("send") &&
          String(call.params.text ?? "").includes("Реклама без erid"),
      ),
    ).toHaveLength(0);
  });

  it("4. toggles paid state on and off", async () => {
    await press(`ad|${adPost.number}|p`);
    let [deal] = await db.select().from(adDeals).where(eq(adDeals.postId, adPost.id));
    if (!deal) throw new Error("ad deal missing");
    expect(deal.paid).toBe(true);
    expect(deal.paidAt?.toISOString()).toBe(clock.now().toISOString());
    await press(`ad|${adPost.number}|p`);
    [deal] = await db.select().from(adDeals).where(eq(adDeals.postId, adPost.id));
    if (!deal) throw new Error("ad deal missing");
    expect(deal.paid).toBe(false);
    expect(deal.paidAt).toBeNull();
  });

  it("5. tracks clicks and preserves rewritten urls in later keyboard edits", async () => {
    const sent = channelCalls(fixture, "sendMessage").find((call) =>
      String(call.params.text ?? "").includes("Рекламный пост"),
    );
    const url = firstKeyboardUrl(sent ?? { params: {} });
    expect(url).toMatch(trackedUrl());

    const publishedBeforeEdits = await postById(db, adPost.id);
    const firstMessageId = publishedBeforeEdits.messageIds[0] as number;
    const edits = channelCalls(fixture, "editMessageReplyMarkup").filter(
      (call) => Number(call.params.message_id) === firstMessageId,
    );
    expect(edits.length).toBeGreaterThan(0);
    expect(firstKeyboardUrl(edits.at(-1) ?? { params: {} })).toBe(url);

    const code = url.split("/r/")[1] as string;
    const response = await fetch(`${publicBaseUrl}/r/${code}`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(TARGET_URL);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const clicks = await db.select().from(linkClicks).where(eq(linkClicks.code, code));
    expect(clicks).toHaveLength(1);
    expect((await fetch(`${publicBaseUrl}/r/ZZZZZZZZ`, { redirect: "manual" })).status).toBe(404);
    expect((await fetch(`${publicBaseUrl}/r/abc`, { redirect: "manual" })).status).toBe(404);

    const published = await postById(db, adPost.id);
    const messageId = published.messageIds[0] as number;
    await fixture.env.fake.deliverWebhook(
      fixture.bot.id,
      callbackQuery(OWNER, `rx|${adPost.number}|0`, {
        chatId: fixture.channel.telegramChatId,
        messageId,
      }),
      { baseUrl: fixture.env.app.address },
    );
    const refresh = await waitFor(async () => {
      const jobs = await fixture.posting.lifecycle.getJobs(["waiting", "delayed"], 0, 20);
      return jobs.find((job) => job.name === "reactions-refresh" && job.data.postId === adPost.id);
    });
    await finishJob(
      fixture.posting.lifecycle,
      fixture.posting.lifecycleEvents,
      refresh.id as string,
    );
    expect(
      firstKeyboardUrl(channelCalls(fixture, "editMessageReplyMarkup").at(-1) ?? { params: {} }),
    ).toBe(url);

    const repeatParent = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Рекламный пост"));
    await db
      .update(posts)
      .set({
        options: {
          ...repeatParent.options,
          repeat: { kind: "every_hours", hours: 1, maxCount: 1 },
        },
      })
      .where(eq(posts.id, repeatParent.id));
    await fixture.publishNow(OWNER, repeatParent);
    await fixture.posting.lifecycle.add(
      "repeat-run",
      { postId: repeatParent.id },
      { jobId: `repeat-test-${repeatParent.id}` },
    );
    const repeatRun = (await finishJob(
      fixture.posting.lifecycle,
      fixture.posting.lifecycleEvents,
      `repeat-test-${repeatParent.id}`,
    )) as { childPostId: string };
    const repeatChild = await postById(db, repeatRun.childPostId);
    expect(repeatChild.parentPostId).toBe(repeatParent.id);
    await finishJob(
      fixture.posting.publish,
      fixture.posting.publishEvents,
      `publish-${repeatChild.id}`,
    );
    const repeatSent = channelCalls(fixture, "sendMessage").at(-1);
    const repeatUrl = firstKeyboardUrl(repeatSent ?? { params: {} });
    expect(repeatUrl).toMatch(trackedUrl());
    expect(repeatUrl).not.toBe(url);
  });

  it("6. leaves the original url when PUBLIC_BASE_URL is absent", async () => {
    const draft = await fixture.draftFrom(OWNER, textUpdate(OWNER, "Без публичного адреса"));
    const note = await noteById(db, draft.noteId as string);
    const service = createClickTrackingService({
      db,
      logger,
      publicBaseUrl: undefined,
      templates: {
        getTemplate: () =>
          Promise.resolve({
            trackClicks: true,
            buttons: [[{ text: "Сайт", url: TARGET_URL }]],
          } as never),
      },
      clock,
    });
    const view: PostView = {
      id: draft.id,
      number: draft.number,
      tenantId: draft.tenantId,
      botId: fixture.bot.id.toString(),
      channelId: draft.channelId,
      kind: "regular",
      profile: "regular",
      status: draft.status,
      publishAt: draft.publishAt,
      publishedAt: null,
      messageIds: [],
      content: note.content,
      noteId: note.id,
      editorTelegramUserId: OWNER.id,
    };
    const transformed = await service.clickTransformer.transform({
      post: view,
      content: note.content,
    });
    expect(transformed).toBe(note.content);
    const links = await db.select().from(trackedLinks).where(eq(trackedLinks.postId, draft.id));
    expect(links).toHaveLength(0);
  });

  it("7. stores member snapshots and skips a channel with a 403", async () => {
    const secondChat = await connectTestChannel(fixture.env, fixture.bot, {
      chatId: -1_009_600_000_100,
      kind: "channel",
      title: "Second",
      rights: ["can_post_messages", "can_edit_messages", "can_delete_messages", "can_invite_users"],
      from: OWNER,
    });
    const [second] = await db
      .select()
      .from(channels)
      .where(eq(channels.telegramChatId, secondChat.id));
    if (!second) throw new Error("second channel was not connected");
    fake.setMemberCount(fixture.channel.telegramChatId, 5520);
    fake.setMemberCount(secondChat.id, 100);
    fake.injectError({
      method: "getChatMemberCount",
      botId: fixture.bot.id,
      chatId: secondChat.id,
      errorCode: 403,
      description: "Forbidden: bot was kicked",
    });

    await addAndFinish(maintenance, "member-snapshots");
    await waitFor(async () => {
      const [row] = await db
        .select()
        .from(channelMemberSnapshots)
        .where(
          and(
            eq(channelMemberSnapshots.channelId, fixture.channel.id),
            eq(channelMemberSnapshots.date, "2026-11-15"),
          ),
        );
      return row ?? null;
    });
    const jobs = await stats.queue.getJobs(["waiting", "delayed", "completed"], 0, 50);
    const snapshotJobs = jobs.filter((job) => job.name === "member-snapshot");
    expect(snapshotJobs.length).toBeGreaterThanOrEqual(2);

    const [mainSnapshot] = await db
      .select()
      .from(channelMemberSnapshots)
      .where(
        and(
          eq(channelMemberSnapshots.channelId, fixture.channel.id),
          eq(channelMemberSnapshots.date, "2026-11-15"),
        ),
      );
    expect(mainSnapshot?.membersCount).toBe(5520);
    const skipped = await db
      .select()
      .from(channelMemberSnapshots)
      .where(eq(channelMemberSnapshots.channelId, second.id));
    expect(skipped).toHaveLength(0);
    for (const job of snapshotJobs) {
      const fresh = (await stats.queue.getJob(job.id as string)) as Job;
      expect(await fresh.getState()).toBe("completed");
    }
    await db.update(channels).set({ isActive: false }).where(eq(channels.id, second.id));
  });

  it("8. captures post stats and handles flood wait and peer errors", async () => {
    const ids = ["1h", "24h", "48h"].map((checkpoint) => `stats-${adPost.id}-${checkpoint}`);
    for (const id of ids) expect(await stats.queue.getJob(id)).toBeTruthy();

    vi.mocked(fakeViews.getViews).mockResolvedValueOnce([
      { messageId: adPost.messageIds[0] as number, views: 340, forwards: 4 },
    ]);
    const first = await finish(stats, ids[0] as string);
    expect(first).toMatchObject({ status: "captured" });
    const [row1h] = await db
      .select()
      .from(postStats)
      .where(and(eq(postStats.postId, adPost.id), eq(postStats.checkpoint, "1h")));
    expect(row1h).toMatchObject({ views: 340, forwards: 4, clicks: 1 });

    vi.mocked(fakeViews.getViews).mockRejectedValueOnce(
      new MtprotoError("flood_wait", { waitSeconds: 5 }),
    );
    const floodJob = (await stats.queue.getJob(ids[1] as string)) as Job;
    await floodJob.promote();
    await waitFor(async () => (await floodJob.getState()) === "delayed" || null, 5_000);
    expect(await floodJob.getState()).not.toBe("failed");
    await floodJob.remove();

    vi.mocked(fakeViews.getViews).mockRejectedValueOnce(new MtprotoError("peer_unavailable"));
    await finish(stats, ids[2] as string);
    const [row48h] = await db
      .select()
      .from(postStats)
      .where(and(eq(postStats.postId, adPost.id), eq(postStats.checkpoint, "48h")));
    if (!row48h) throw new Error("48h stats row missing");
    expect(row48h.views).toBeNull();
  });

  it("9. disables stats jobs and the refresh button without MTProto", async () => {
    await pauseWorkers(fixture);
    let isolated: PostingFixture | null = null;
    try {
      isolated = await createPostingFixture({
        logger,
        clock,
        owner: OWNER,
        adminId: ADMIN.id,
        username: "pomogay_test",
        overrides: { views: null },
      });
      const draft = await isolated.draftFrom(OWNER, textUpdate(OWNER, "Обычный пост"));
      await isolated.publishNow(OWNER, draft);
      for (const checkpoint of ["1h", "24h", "48h"]) {
        expect(await stats.queue.getJob(`stats-${draft.id}-${checkpoint}`)).toBeUndefined();
      }
      await sendPrivateMessage(isolated.env, isolated.bot, OWNER, `/post${draft.number}`);
      expect(lastButtons(isolated.env, isolated.bot, OWNER)).not.toContain(`st|${draft.number}|v`);
    } finally {
      if (isolated) await isolated.close();
      await resumeWorkers(fixture);
    }
  });

  it("10. builds the monthly report with snapshots, posts, deals and finance", async () => {
    const reportChat = await connectTestChannel(fixture.env, fixture.bot, {
      chatId: -1_009_600_000_200,
      kind: "channel",
      title: "Report",
      rights: ["can_post_messages", "can_edit_messages", "can_delete_messages", "can_invite_users"],
      from: OWNER,
    });
    const [reportRow] = await db
      .select()
      .from(channels)
      .where(eq(channels.telegramChatId, reportChat.id));
    if (!reportRow) throw new Error("report channel was not connected");

    await db.insert(channelMemberSnapshots).values([
      {
        tenantId: reportRow.tenantId,
        channelId: reportRow.id,
        date: "2026-10-31",
        membersCount: 5000,
        capturedAt: new Date("2026-10-31T12:00:00Z"),
      },
      {
        tenantId: reportRow.tenantId,
        channelId: reportRow.id,
        date: "2026-11-14",
        membersCount: 5120,
        capturedAt: new Date("2026-11-14T12:00:00Z"),
      },
    ]);

    const postRows = Array.from({ length: 5 }, (_, index) => ({
      tenantId: reportRow.tenantId,
      number: 101 + index,
      channelId: reportRow.id,
      kind: index < 3 ? ("regular" as const) : ("ad" as const),
      status: "published" as const,
      publishAt: new Date(Date.UTC(2026, 10, 5 + index, 9)),
      publishedAt: new Date(Date.UTC(2026, 10, 5 + index, 9)),
      options: {},
      editorTelegramUserId: index < 2 ? OWNER.id : OWNER.id + 1,
    }));
    const insertedPosts = await db.insert(posts).values(postRows).returning();
    await db.insert(adDeals).values([
      {
        tenantId: reportRow.tenantId,
        postId: insertedPosts[3]?.id as string,
        priceMinor: 1_650_000,
        paid: true,
      },
      {
        tenantId: reportRow.tenantId,
        postId: insertedPosts[4]?.id as string,
        priceMinor: 800_000,
        paid: false,
      },
    ]);
    await db.insert(financeEntries).values([
      {
        tenantId: reportRow.tenantId,
        number: -1,
        channelId: reportRow.id,
        date: "2026-11-10",
        kind: "income",
        amountMinor: 200_000,
        category: "services",
        createdBy: OWNER.id,
      },
      {
        tenantId: reportRow.tenantId,
        number: -2,
        channelId: reportRow.id,
        date: "2026-11-11",
        kind: "expense",
        amountMinor: 500_000,
        category: "ads",
        createdBy: OWNER.id,
      },
    ]);

    await press(`st|${reportRow.number}|m.202611`);
    const report = texts(fixture).at(-1) ?? "";
    for (const fragment of [
      "5 120 (+120)",
      "Посты: 5 — обычные 3, рекламные 2",
      "16 500 ₽",
      "2 000 ₽",
      "5 000 ₽",
      "13 500 ₽",
      "42 ₽",
      "8 000 ₽ (1)",
    ]) {
      expect(report).toContain(fragment);
    }
    await db.update(channels).set({ isActive: false }).where(eq(channels.id, reportRow.id));
  });

  it("11. saves and deletes finance entries and rejects invalid input", async () => {
    await send("/expense 5000 закупка рекламы");
    await press("fe|0|cat.ads");
    await waitFor(async () => {
      const rows = await db
        .select()
        .from(financeEntries)
        .where(and(eq(financeEntries.channelId, fixture.channel.id), eq(financeEntries.number, 1)));
      return rows[0] ?? null;
    });
    const [entry] = await db
      .select()
      .from(financeEntries)
      .where(and(eq(financeEntries.channelId, fixture.channel.id), eq(financeEntries.number, 1)));
    expect(entry).toMatchObject({
      date: "2026-11-15",
      kind: "expense",
      amountMinor: 500_000,
      category: "ads",
    });

    const beforeInvalid = texts(fixture).length;
    await send("/income abc");
    expect(
      texts(fixture)
        .slice(beforeInvalid)
        .some((text) => text.includes("Не понял сумму")),
    ).toBe(true);

    const entriesData = `st|${fixture.channel.number}|f.202611`;
    await press(entriesData);
    const deleteData = lastButtons(fixture.env, fixture.bot, OWNER).find((data) =>
      data.startsWith("fe|1|d."),
    );
    if (!deleteData) throw new Error("delete callback missing");
    expect(deleteData.length).toBeLessThanOrEqual(64);

    await press(deleteData);
    expect(lastButtons(fixture.env, fixture.bot, OWNER)).toContain(entriesData);
    await press(entriesData);
    expect(texts(fixture).at(-1)).toContain("доходы и расходы");

    await press(deleteData);
    await press(deleteData.replace("|d.", "|dy."));
    await waitFor(async () => {
      const rows = await db.select().from(financeEntries).where(eq(financeEntries.number, 1));
      return rows.length === 0 ? true : null;
    });
    expect(lastButtons(fixture.env, fixture.bot, OWNER)).toContain(entriesData);
  });

  it("11a. shows the main menu instead of a looping back button in the single-channel report", async () => {
    await send("/statistic");
    const buttons = lastButtons(fixture.env, fixture.bot, OWNER);
    expect(buttons).toContain("mm|home");
    expect(buttons).not.toContain("st|0|h");
  });

  it("11b. answers a stale button during an analytics dialog and keeps waiting", async () => {
    await press("av|0|n");
    await press("st|0|ds");
    const answers = fake
      .calls({ botId: fixture.bot.id, method: "answerCallbackQuery" })
      .map((call) => String(call.params.text ?? ""));
    expect(answers.at(-1)).toBe("Сначала завершите ввод или нажмите «Отмена»");

    await send("Навигация Рекламодатель");
    expect(texts(fixture).at(-1)).toContain("Юридическое название для маркировки");
    await press("mm|cancel");
  });

  it("12. sends the advertiser report without buttons", async () => {
    const before = fake.calls({ botId: fixture.bot.id, method: "sendMessage" }).length;
    await press(`av|${adPost.number}|r`);
    const calls = fake
      .calls({ botId: fixture.bot.id, method: "sendMessage" })
      .slice(before)
      .filter((call) => Number(call.params.chat_id) === OWNER.id);
    const report = calls.at(-1);
    expect(report).toBeTruthy();
    expect(report?.params.reply_markup).toBeUndefined();
    const text = norm(String(report?.params.text ?? ""));
    const published = await postById(db, adPost.id);
    expect(text).toContain(`https://t.me/pomogay_test/${published.messageIds[0]}`);
    expect(text).toContain("340");
    expect(text).toContain("—");
  });

  it("13. sends, deduplicates and disables the daily summary", async () => {
    setBotMember(fixture.env, fixture.bot, fixture.channel.telegramChatId, "administrator", [
      "can_post_messages",
      "can_edit_messages",
      "can_delete_messages",
      "can_pin_messages",
      "can_invite_users",
      "can_send_welcome_messages",
    ]);
    await press("st|0|ds");
    const [subscription] = await db
      .select()
      .from(reportSubscriptions)
      .where(eq(reportSubscriptions.telegramUserId, OWNER.id));
    if (!subscription) throw new Error("daily summary subscription missing");
    await addAndFinish(maintenance, "daily-summary");
    const summaryJobId = `daily-summary-${subscription.id}-20261115`;
    expect(await notifications.queue.getJob(summaryJobId)).toBeTruthy();
    await finish(notifications, summaryJobId);
    const summary = norm(
      String(
        fake
          .calls({ botId: fixture.bot.id, method: "sendMessage" })
          .filter((call) => Number(call.params.chat_id) === OWNER.id)
          .at(-1)?.params.text ?? "",
      ),
    );
    expect(summary).toContain(fixture.channel.title);
    expect(summary).toContain("5520");
    expect(summary).toContain("✅");

    await addAndFinish(maintenance, "daily-summary");
    const jobs = (
      await notifications.queue.getJobs(["waiting", "delayed", "active", "completed"], 0, 50)
    ).filter((job) => job.name === "daily-summary-user");
    expect(new Set(jobs.map((job) => job.id)).size).toBe(1);

    fake.injectError({
      method: "sendMessage",
      botId: fixture.bot.id,
      chatId: OWNER.id,
      errorCode: 403,
      description: "Forbidden: bot was blocked by the user",
    });
    await addAndFinish(notifications, "daily-summary-user", {
      subscriptionId: subscription.id,
    });
    const [disabled] = await db
      .select()
      .from(reportSubscriptions)
      .where(eq(reportSubscriptions.id, subscription.id));
    if (!disabled) throw new Error("daily summary subscription vanished");
    expect(disabled.enabled).toBe(false);
  });

  it("14. keeps secrets, personal data and urls out of logs", () => {
    const joined = lines.join("\n");
    for (const forbidden of [
      "7707083893",
      "Ромашка",
      "2VtzqxYz1",
      "example.com/a",
      fixture.bot.token,
    ]) {
      expect(joined).not.toContain(forbidden);
    }
  });
});
