import { QueueEvents, type Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import type { Update } from "grammy/types";
import type { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  QUEUE_NAMES,
  closeRedis,
  createQueue,
  createRedisConnection,
} from "../src/infrastructure/queue/index.js";
import {
  broadcastDeliveries,
  broadcasts,
  subscribers,
  welcomeMessages,
  type SubscriberRow,
} from "../src/modules/audience/schema.js";
import type { BotRightName } from "../src/modules/channels/models/channel-rights.js";
import { channels, type ChannelRow } from "../src/modules/channels/schema.js";
import type { PostContentJson } from "../src/modules/posts/index.js";
import {
  MINUTE_MS,
  createManualClock,
  type DomainError,
  type ManualClock,
  type Result,
  type TenantContext,
} from "../src/shared/index.js";
import { TEST_REDIS_URL, captureLogs, type CapturedLogs } from "./setup/services.js";
import {
  connectTestChannel,
  createTenantWithBot,
  deliver,
  lastButtons,
  setBotMember,
} from "./support/channel-fixtures.js";
import {
  FULL_CHANNEL_RIGHTS,
  createPostingFixture,
  finishJob,
  waitFor,
  type PostingFixture,
} from "./support/posting-fixtures.js";
import { callbackQuery, privateText, tgUser } from "./support/updates.js";
import {
  chatJoinRequest,
  chatMemberUpdate,
  privateMyChatMember,
  startCommand,
} from "./fixtures/audience/updates.js";

const ADMIN = tgUser({ id: 9_700_000_001, languageCode: "en" });
const OWNER = tgUser({ id: 9_700_000_002, languageCode: "en", username: "owner" });
const OTHER_OWNER = tgUser({ id: 9_700_000_003, languageCode: "en", username: "other" });
const WELCOME_TEXT = "Добро пожаловать-FIXTURE";
const BROADCAST_TEXT = "Рассылка-FIXTURE";
const AUDIENCE_RIGHTS: readonly BotRightName[] = [
  ...FULL_CHANNEL_RIGHTS,
  "can_send_welcome_messages",
];
const RIGHTS_WITHOUT_INVITE = AUDIENCE_RIGHTS.filter((right) => right !== "can_invite_users");

let logger: CapturedLogs;
let clock: ManualClock;
let fx: PostingFixture;
let queueRedis: Redis;
let eventsRedis: Redis;
let audienceQueue: Queue;
let audienceEvents: QueueEvents;
let nextExtraChatId = -1_009_700_000_000;

const db = () => fx.db();
const audience = () => fx.posting.app.audience;

function tenant(actorTelegramId = OWNER.id): TenantContext {
  return {
    tenantId: fx.channel.tenantId,
    botId: fx.channel.botId,
    actorTelegramId,
    role: "owner",
  };
}

function unwrap<T>(result: Result<T, DomainError>): T {
  if (!result.ok)
    throw new Error(`service failed: ${result.error.code}/${result.error.messageKey}`);
  return result.value;
}

function content(text: string): PostContentJson {
  return {
    version: 1,
    text,
    entities: [],
    media: [],
    linkPreview: null,
    buttons: [],
    showCaptionAboveMedia: false,
    meta: { sourceMessageIds: [], mediaGroupId: null },
  };
}

async function configureJoin(input: {
  autoApprove?: boolean;
  approveDelaySeconds?: number;
  welcomes?: readonly number[];
  welcome?: boolean;
}): Promise<void> {
  const t = tenant();
  const channelId = fx.channel.id;
  if (input.autoApprove) {
    unwrap(await audience().joinSettings.toggleAutoApprove(t, channelId));
  }
  if (input.approveDelaySeconds) {
    unwrap(await audience().joinSettings.setApproveDelay(t, channelId, input.approveDelaySeconds));
  }
  for (const delaySeconds of input.welcomes ?? []) {
    unwrap(
      await audience().joinSettings.addWelcome(t, channelId, content(WELCOME_TEXT), delaySeconds),
    );
  }
  if (input.welcome) {
    unwrap(await audience().joinSettings.toggleWelcome(t, channelId));
  }
}

async function send(update: Update, bot = fx.bot): Promise<void> {
  await deliver(fx.env, bot, update);
}

async function press(data: string): Promise<string> {
  const update = callbackQuery(OWNER, data, { chatId: OWNER.id, messageId: 1 });
  await send(update);
  return update.callback_query?.id ?? "";
}

function answerFor(callbackQueryId: string) {
  return apiCalls("answerCallbackQuery").find(
    (call) => call.params.callback_query_id === callbackQueryId,
  );
}

function privateCalls() {
  return fx.fake
    .calls({ botId: fx.bot.id })
    .filter(
      (call) =>
        (call.method === "sendMessage" || call.method === "editMessageText") &&
        Number(call.params.chat_id) === OWNER.id,
    );
}

function lastPrivateText(): string {
  return String(privateCalls().at(-1)?.params.text ?? "");
}

function ownerButtons(): string[] {
  return lastButtons(fx.env, fx.bot, OWNER);
}

async function welcomeRows() {
  return db().select().from(welcomeMessages).where(eq(welcomeMessages.channelId, fx.channel.id));
}

async function subscriberOf(channelId: string, userId: number): Promise<SubscriberRow> {
  const [row] = await db()
    .select()
    .from(subscribers)
    .where(and(eq(subscribers.channelId, channelId), eq(subscribers.telegramUserId, userId)));
  if (!row) throw new Error(`subscriber ${userId} not found`);
  return row;
}

async function subscriberRows(userId: number): Promise<SubscriberRow[]> {
  return db().select().from(subscribers).where(eq(subscribers.telegramUserId, userId));
}

async function seedSubscriber(
  channelId: string,
  userId: number,
  options: { reachable?: boolean; blocked?: boolean } = {},
): Promise<SubscriberRow> {
  const now = new Date();
  const [row] = await db()
    .insert(subscribers)
    .values({
      tenantId: fx.channel.tenantId,
      channelId,
      telegramUserId: userId,
      userChatId: userId,
      status: "member",
      source: "chat_member",
      joinedAt: now,
      reachable: options.reachable ?? true,
      blocked: options.blocked ?? false,
    })
    .returning();
  if (!row) throw new Error("subscriber seed failed");
  return row;
}

async function seedAudience(channelId: string, userIds: readonly number[]): Promise<void> {
  const now = new Date();
  await db()
    .insert(subscribers)
    .values(
      userIds.map((userId) => ({
        tenantId: fx.channel.tenantId,
        channelId,
        telegramUserId: userId,
        userChatId: userId,
        status: "member" as const,
        source: "chat_member" as const,
        joinedAt: now,
        reachable: true,
      })),
    );
}

function nextChatId(): number {
  nextExtraChatId -= 1;
  return nextExtraChatId;
}

async function connectExtraChannel(title = "Second"): Promise<ChannelRow> {
  const chatId = nextChatId();
  await connectTestChannel(fx.env, fx.bot, {
    chatId,
    kind: "channel",
    title,
    rights: AUDIENCE_RIGHTS,
    from: OWNER,
  });
  const [row] = await db().select().from(channels).where(eq(channels.telegramChatId, chatId));
  if (!row) throw new Error(`channel ${chatId} not connected`);
  return row;
}

async function channelByChat(chatId: number): Promise<ChannelRow> {
  const [row] = await db().select().from(channels).where(eq(channels.telegramChatId, chatId));
  if (!row) throw new Error(`channel ${chatId} missing`);
  return row;
}

async function runAudienceJob(jobId: string, timeoutMs = 12_000): Promise<unknown> {
  return finishJob(audienceQueue, audienceEvents, jobId, timeoutMs);
}

function apiCalls(method: string) {
  return fx.fake.calls({ botId: fx.bot.id, method });
}

function textSends(text: string) {
  return apiCalls("sendMessage").filter((call) => call.params.text === text);
}

async function createBroadcast(
  channelIds: readonly string[],
  sendAt: Date | "now" = "now",
): Promise<{ id: string; number: number; jobId: string }> {
  const draft = unwrap(await audience().broadcasts.createDraft(tenant(), content(BROADCAST_TEXT)));
  unwrap(await audience().broadcasts.schedule(tenant(), draft.id, channelIds, sendAt));
  return { ...draft, jobId: `broadcast-${draft.id}` };
}

async function broadcastRow(id: string) {
  const [row] = await db().select().from(broadcasts).where(eq(broadcasts.id, id));
  if (!row) throw new Error(`broadcast ${id} missing`);
  return row;
}

async function deliveryStatuses(broadcastId: string): Promise<Map<number, string>> {
  const rows = await db()
    .select()
    .from(broadcastDeliveries)
    .where(eq(broadcastDeliveries.broadcastId, broadcastId));
  return new Map(rows.map((row) => [row.telegramUserId, row.status]));
}

beforeEach(async () => {
  logger = captureLogs();
  clock = createManualClock(Date.now());
  queueRedis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "queue" });
  audienceQueue = createQueue(QUEUE_NAMES.audience, queueRedis);
  await audienceQueue.obliterate({ force: true });

  fx = await createPostingFixture({ logger, clock, owner: OWNER, adminId: ADMIN.id });
  setBotMember(fx.env, fx.bot, fx.channel.telegramChatId, "administrator", AUDIENCE_RIGHTS);

  eventsRedis = createRedisConnection({ url: TEST_REDIS_URL, logger, role: "worker" });
  audienceEvents = new QueueEvents(QUEUE_NAMES.audience, { connection: eventsRedis });
  await audienceEvents.waitUntilReady();
});

afterEach(async () => {
  await fx.close();
  await audienceEvents.close();
  await audienceQueue.close();
  await closeRedis(eventsRedis);
  await closeRedis(queueRedis);
  const leaked = logger.capturedLines.filter(
    (line) => line.includes(WELCOME_TEXT) || line.includes(BROADCAST_TEXT),
  );
  expect(leaked).toEqual([]);
});

describe("audience join requests and subscribers", () => {
  it("1. auto-approve accepts a request and a later chat_member join keeps the member", async () => {
    await configureJoin({ autoApprove: true });
    const userId = 800_000_101;

    await send(
      chatJoinRequest({
        chatId: fx.channel.telegramChatId,
        userId,
        userChatId: userId,
        inviteLinkName: "launch",
      }),
    );

    expect(apiCalls("approveChatJoinRequest")).toHaveLength(1);
    const requested = await subscriberOf(fx.channel.id, userId);
    expect(requested.status).toBe("member");
    expect(requested.inviteLinkName).toBe("launch");

    await send(
      chatMemberUpdate({
        chatId: fx.channel.telegramChatId,
        userId,
        from: "left",
        to: "member",
        inviteLinkName: "launch",
      }),
    );
    const joined = await subscriberOf(fx.channel.id, userId);
    expect(joined.status).toBe("member");
    expect(joined.joinedAt).not.toBeNull();
  });

  it("2. welcomes go before approval; delayed welcome and approval jobs complete", async () => {
    await configureJoin({ autoApprove: true, welcomes: [0, 30], welcome: true });
    const userId = 800_000_102;

    await send(chatJoinRequest({ chatId: fx.channel.telegramChatId, userId, userChatId: userId }));
    const subscriber = await subscriberOf(fx.channel.id, userId);
    const welcomeJobId = `welcome-${subscriber.id}-2`;
    const approveJobId = `approve-${fx.channel.id}-${userId}`;
    expect(await audienceQueue.getJob(welcomeJobId)).toBeDefined();
    expect(await audienceQueue.getJob(approveJobId)).toBeDefined();
    expect(textSends(WELCOME_TEXT)).toHaveLength(1);
    expect(apiCalls("approveChatJoinRequest")).toHaveLength(0);

    await runAudienceJob(welcomeJobId);
    expect(textSends(WELCOME_TEXT)).toHaveLength(2);
    await runAudienceJob(approveJobId);
    expect(apiCalls("approveChatJoinRequest")).toHaveLength(1);

    const calls = fx.fake.calls({ botId: fx.bot.id });
    const firstWelcome = calls.findIndex(
      (call) => call.method === "sendMessage" && call.params.text === WELCOME_TEXT,
    );
    const approve = calls.findIndex((call) => call.method === "approveChatJoinRequest");
    expect(firstWelcome).toBeGreaterThanOrEqual(0);
    expect(approve).toBeGreaterThan(firstWelcome);
    expect((await subscriberOf(fx.channel.id, userId)).reachable).toBe(true);
  });

  it("3. a welcome job outside the five-minute window is skipped and logged", async () => {
    await configureJoin({ welcomes: [30], welcome: true });
    const userId = 800_000_103;
    await send(chatJoinRequest({ chatId: fx.channel.telegramChatId, userId, userChatId: userId }));
    const subscriber = await subscriberOf(fx.channel.id, userId);
    await db()
      .update(subscribers)
      .set({ requestedAt: new Date(Date.now() - 6 * MINUTE_MS), reachable: false })
      .where(eq(subscribers.id, subscriber.id));

    await runAudienceJob(`welcome-${subscriber.id}-1`);

    expect(textSends(WELCOME_TEXT)).toHaveLength(0);
    expect(
      logger.capturedLines.some((line) => line.includes("welcome skipped: window expired")),
    ).toBe(true);
  });

  it("4. a 403 welcome answer marks the subscriber blocked", async () => {
    await configureJoin({ welcomes: [0], welcome: true });
    const userId = 800_000_104;
    fx.fake.injectError({
      method: "sendMessage",
      botId: fx.bot.id,
      chatId: userId,
      errorCode: 403,
      description: "Forbidden: bot was blocked by the user",
    });

    await send(chatJoinRequest({ chatId: fx.channel.telegramChatId, userId, userChatId: userId }));

    expect((await subscriberOf(fx.channel.id, userId)).blocked).toBe(true);
  });

  it("5. missing invite rights block the setting and an approve job notifies once without retry", async () => {
    setBotMember(fx.env, fx.bot, fx.channel.telegramChatId, "administrator", RIGHTS_WITHOUT_INVITE);
    const denied = await audience().joinSettings.toggleAutoApprove(tenant(), fx.channel.id);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.messageKey).toBe("audience-rights-missing");

    setBotMember(fx.env, fx.bot, fx.channel.telegramChatId, "administrator", AUDIENCE_RIGHTS);
    await configureJoin({ autoApprove: true, approveDelaySeconds: 30 });
    clock.advance(11 * MINUTE_MS);
    setBotMember(fx.env, fx.bot, fx.channel.telegramChatId, "administrator", RIGHTS_WITHOUT_INVITE);
    fx.fake.clearCalls();
    const userId = 800_000_105;
    await send(chatJoinRequest({ chatId: fx.channel.telegramChatId, userId, userChatId: userId }));

    await runAudienceJob(`approve-${fx.channel.id}-${userId}`);

    expect(apiCalls("approveChatJoinRequest")).toHaveLength(0);
    expect(apiCalls("sendMessage")).toHaveLength(1);
    const job = await audienceQueue.getJob(`approve-${fx.channel.id}-${userId}`);
    expect(await job?.getState()).toBe("completed");
  });

  it("6. chat_member leave marks left_at and bot user updates are ignored", async () => {
    const userId = 800_000_106;
    await send(
      chatMemberUpdate({ chatId: fx.channel.telegramChatId, userId, from: "left", to: "member" }),
    );
    expect((await subscriberOf(fx.channel.id, userId)).status).toBe("member");

    await send(
      chatMemberUpdate({ chatId: fx.channel.telegramChatId, userId, from: "member", to: "left" }),
    );
    const left = await subscriberOf(fx.channel.id, userId);
    expect(left.status).toBe("left");
    expect(left.leftAt).not.toBeNull();

    await send(
      chatMemberUpdate({
        chatId: fx.channel.telegramChatId,
        userId: fx.bot.id,
        from: "member",
        to: "left",
        isBot: true,
      }),
    );
    expect(await subscriberRows(fx.bot.id)).toEqual([]);
  });

  it("7. the sub deep link marks this bot's rows reachable and ignores another bot's payload", async () => {
    const second = await connectExtraChannel("Second");
    const firstUser = 800_000_107;
    await seedSubscriber(fx.channel.id, firstUser, { reachable: false });
    await seedSubscriber(second.id, firstUser, { reachable: false });
    fx.fake.clearCalls();

    await send(startCommand(firstUser, `sub_${fx.channel.number}`));

    for (const row of await subscriberRows(firstUser)) {
      expect(row.reachable).toBe(true);
      expect(row.blocked).toBe(false);
    }

    const otherBot = await createTenantWithBot(fx.env, OTHER_OWNER, "other_audience_bot");
    const ownNumbers = new Set([fx.channel.number, second.number]);
    let otherChannel: ChannelRow | null = null;
    for (let index = 0; index < 4; index += 1) {
      const chatId = nextChatId();
      await connectTestChannel(fx.env, otherBot, {
        chatId,
        kind: "channel",
        title: `Other ${index}`,
        rights: AUDIENCE_RIGHTS,
        from: OTHER_OWNER,
      });
      const row = await channelByChat(chatId);
      if (!ownNumbers.has(row.number)) {
        otherChannel = row;
        break;
      }
    }
    if (!otherChannel) throw new Error("could not create a non-colliding other-bot channel");

    const secondUser = 800_000_108;
    await seedSubscriber(fx.channel.id, secondUser, { reachable: false });
    await seedSubscriber(second.id, secondUser, { reachable: false });
    fx.fake.clearCalls();
    await send(startCommand(secondUser, `sub_${otherChannel.number}`));

    for (const row of await subscriberRows(secondUser)) expect(row.reachable).toBe(false);
    expect(
      apiCalls("sendMessage").filter((call) => Number(call.params.chat_id) === secondUser),
    ).toHaveLength(0);
  });

  it("8. a private block marks blocked and an unblock clears it", async () => {
    const userId = 800_000_109;
    await seedSubscriber(fx.channel.id, userId, { reachable: true });

    await send(privateMyChatMember({ userId, to: "kicked" }));
    expect((await subscriberOf(fx.channel.id, userId)).blocked).toBe(true);

    await send(privateMyChatMember({ userId, to: "member" }));
    expect((await subscriberOf(fx.channel.id, userId)).blocked).toBe(false);
  });
});

describe("audience broadcasts", () => {
  it("9. a two-channel broadcast deduplicates users and reports three deliveries", async () => {
    const second = await connectExtraChannel("Second");
    const shared = 800_000_201;
    const onlyFirst = 800_000_202;
    const onlySecond = 800_000_203;
    await seedSubscriber(fx.channel.id, shared);
    await seedSubscriber(second.id, shared);
    await seedSubscriber(fx.channel.id, onlyFirst);
    await seedSubscriber(second.id, onlySecond);
    await seedSubscriber(fx.channel.id, 800_000_204, { blocked: true });
    await seedSubscriber(second.id, 800_000_205, { reachable: false });
    fx.fake.clearCalls();

    const broadcast = await createBroadcast([fx.channel.id, second.id]);
    await runAudienceJob(broadcast.jobId);

    const sends = textSends(BROADCAST_TEXT);
    expect(sends).toHaveLength(3);
    expect(new Set(sends.map((call) => Number(call.params.chat_id)))).toEqual(
      new Set([shared, onlyFirst, onlySecond]),
    );
    const deliveries = await deliveryStatuses(broadcast.id);
    expect([...deliveries.values()].filter((status) => status === "sent")).toHaveLength(3);
    const row = await broadcastRow(broadcast.id);
    expect(row).toMatchObject({ status: "done", total: 3, sent: 3 });
    const edits = apiCalls("editMessageText");
    expect(edits.length).toBeGreaterThan(0);
    expect(String(edits.at(-1)?.params.text)).toContain("Delivered: 3");
  });

  it("10. blocked and unreachable recipients update counters and subscriber flags", async () => {
    const blockedUser = 800_000_211;
    const missingUser = 800_000_212;
    const okUser = 800_000_213;
    await seedSubscriber(fx.channel.id, blockedUser);
    await seedSubscriber(fx.channel.id, missingUser);
    await seedSubscriber(fx.channel.id, okUser);
    fx.fake.injectError({
      method: "sendMessage",
      botId: fx.bot.id,
      chatId: blockedUser,
      errorCode: 403,
      description: "Forbidden: bot was blocked by the user",
    });
    fx.fake.injectError({
      method: "sendMessage",
      botId: fx.bot.id,
      chatId: missingUser,
      errorCode: 400,
      description: "Bad Request: chat not found",
    });
    fx.fake.clearCalls();

    const broadcast = await createBroadcast([fx.channel.id]);
    await runAudienceJob(broadcast.jobId);

    const row = await broadcastRow(broadcast.id);
    expect(row).toMatchObject({ status: "done", sent: 1, blocked: 1, unreachable: 1 });
    expect((await deliveryStatuses(broadcast.id)).get(blockedUser)).toBe("blocked");
    expect((await deliveryStatuses(broadcast.id)).get(missingUser)).toBe("unreachable");
    expect((await subscriberOf(fx.channel.id, blockedUser)).blocked).toBe(true);
    expect((await subscriberOf(fx.channel.id, missingUser)).reachable).toBe(false);
  });

  it("11. a retried broadcast does not send twice to a completed user", async () => {
    const first = 800_000_221;
    const failing = 800_000_222;
    const third = 800_000_223;
    await seedSubscriber(fx.channel.id, first);
    await seedSubscriber(fx.channel.id, failing);
    await seedSubscriber(fx.channel.id, third);
    fx.fake.injectError({
      method: "sendMessage",
      botId: fx.bot.id,
      chatId: failing,
      times: 4,
      errorCode: 502,
      description: "Bad Gateway",
      retryAfter: 0,
    });
    fx.fake.clearCalls();

    const broadcast = await createBroadcast([fx.channel.id]);
    await runAudienceJob(broadcast.jobId, 20_000);

    const firstSends = textSends(BROADCAST_TEXT).filter(
      (call) => Number(call.params.chat_id) === first,
    );
    expect(firstSends).toHaveLength(1);
    const row = await broadcastRow(broadcast.id);
    expect(row).toMatchObject({ status: "done", sent: 3, failed: 0 });
    expect((await deliveryStatuses(broadcast.id)).get(failing)).toBe("sent");
  });

  it("12. cancelling removes a scheduled job and stops an active broadcast", async () => {
    await seedSubscriber(fx.channel.id, 800_000_231);
    const scheduled = await createBroadcast(
      [fx.channel.id],
      new Date(clock.nowMs() + 60 * MINUTE_MS),
    );
    expect(await audienceQueue.getJob(scheduled.jobId)).toBeDefined();

    unwrap(await audience().broadcasts.cancel(tenant(), scheduled.number));
    expect(await audienceQueue.getJob(scheduled.jobId)).toBeUndefined();
    expect((await broadcastRow(scheduled.id)).status).toBe("cancelled");

    const userIds = Array.from({ length: 300 }, (_, index) => 800_001_000 + index);
    await seedAudience(fx.channel.id, userIds);
    fx.fake.setLatency(50);
    fx.fake.clearCalls();
    const active = await createBroadcast([fx.channel.id]);
    const job = await audienceQueue.getJob(active.jobId);
    expect(job).toBeDefined();
    await waitFor(async () => (textSends(BROADCAST_TEXT).length > 0 ? true : null));

    unwrap(await audience().broadcasts.cancel(tenant(), active.number));
    await runAudienceJob(active.jobId, 20_000);

    expect((await broadcastRow(active.id)).status).toBe("cancelled");
    expect(textSends(BROADCAST_TEXT).length).toBeLessThan(userIds.length);
  });
});

describe("audience navigation dialogs", () => {
  it("15. welcome Cancel at the content step returns toward the list and keeps later text unsaved", async () => {
    const back = `au|${fx.channel.number}|wl`;
    await press(`au|${fx.channel.number}|wa`);
    expect(lastPrivateText()).toBe(
      "Send the welcome message: text or one photo/video with a caption.",
    );

    await press("au|0|cx");

    expect(lastPrivateText()).toBe("Cancelled.");
    expect(ownerButtons()).toContain(back);
    await press(back);
    expect(lastPrivateText()).toContain("Welcome messages (0 of 5):");

    await send(privateText(OWNER, "Not a welcome after cancel"));
    expect(await welcomeRows()).toHaveLength(0);
  });

  it("16. welcome Cancel at the delay step returns toward the list and saves nothing", async () => {
    const back = `au|${fx.channel.number}|wl`;
    await press(`au|${fx.channel.number}|wa`);
    await send(privateText(OWNER, "Welcome content that must be discarded"));
    expect(lastPrivateText()).toBe("When to send it after the request?");
    expect(ownerButtons()).toContain(`au|${fx.channel.number}|wt.0.0`);

    await press("au|0|cx");

    expect(lastPrivateText()).toBe("Cancelled.");
    expect(ownerButtons()).toContain(back);
    await press(back);
    expect(lastPrivateText()).toContain("Welcome messages (0 of 5):");

    await send(privateText(OWNER, "Text after the delay-step cancel"));
    expect(await welcomeRows()).toHaveLength(0);
  });

  it("17. a stale button during the welcome dialog is answered and input still works", async () => {
    await press(`au|${fx.channel.number}|wa`);

    const staleQueryId = await press("bc|0|l.0");

    expect(answerFor(staleQueryId)?.params.text).toBe("Finish the input or press Cancel first");
    expect(lastPrivateText()).toBe(
      "Send the welcome message: text or one photo/video with a caption.",
    );

    await send(privateText(OWNER, "Welcome content after a stale button"));
    expect(lastPrivateText()).toBe("When to send it after the request?");
    expect(ownerButtons()).toContain(`au|${fx.channel.number}|wt.0.0`);
  });

  it("18. broadcast Cancel buttons discard drafts and the local one shows Back to the list", async () => {
    await press("bc|0|n");
    await send(privateText(OWNER, "Broadcast draft that must be discarded"));
    const draft = await waitFor(async () => {
      const rows = await db()
        .select()
        .from(broadcasts)
        .where(eq(broadcasts.tenantId, fx.channel.tenantId));
      return rows[0] ?? null;
    });
    expect(draft.status).toBe("draft");

    await press("bc|0|cx");

    expect(lastPrivateText()).toBe("Cancelled.");
    expect(ownerButtons()).toContain("bc|0|l.0");
    expect(
      await db().select().from(broadcasts).where(eq(broadcasts.tenantId, fx.channel.tenantId)),
    ).toHaveLength(0);

    await press("bc|0|n");
    await send(privateText(OWNER, "Broadcast draft for the shared cancel"));
    await waitFor(async () => {
      const rows = await db()
        .select()
        .from(broadcasts)
        .where(eq(broadcasts.tenantId, fx.channel.tenantId));
      return rows[0] ?? null;
    });

    const sharedCancelQueryId = await press("mm|cancel");

    expect(answerFor(sharedCancelQueryId)?.params.text).toBe("Cancelled.");
    expect(
      await db().select().from(broadcasts).where(eq(broadcasts.tenantId, fx.channel.tenantId)),
    ).toHaveLength(0);
  });
});

describe("audience webhook edge cases", () => {
  it("19. a duplicated chat_join_request update is processed once", async () => {
    await configureJoin({ autoApprove: true });
    const userId = 800_000_301;
    const update = chatJoinRequest({
      chatId: fx.channel.telegramChatId,
      userId,
      userChatId: userId,
    });

    await send(update);
    await send(update);

    expect(await subscriberRows(userId)).toHaveLength(1);
    expect(apiCalls("approveChatJoinRequest")).toHaveLength(1);
  });

  it("20. a join request for an inactive channel is ignored", async () => {
    await configureJoin({ autoApprove: true });
    await db().update(channels).set({ isActive: false }).where(eq(channels.id, fx.channel.id));
    fx.fake.clearCalls();
    const userId = 800_000_302;

    await send(chatJoinRequest({ chatId: fx.channel.telegramChatId, userId, userChatId: userId }));

    expect(await subscriberRows(userId)).toEqual([]);
    expect(apiCalls("approveChatJoinRequest")).toHaveLength(0);
    expect(apiCalls("sendMessage")).toHaveLength(0);
  });
});
