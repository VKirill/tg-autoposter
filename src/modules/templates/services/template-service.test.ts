import { describe, expect, it, vi } from "vitest";

import type { I18n } from "../../../infrastructure/i18n/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import { ok, type TenantContext } from "../../../shared/index.js";
import type { ChannelView } from "../../channels/index.js";
import { mergeDefaults, type PostContentJson } from "../../posts/index.js";
import type { TemplateStore } from "../repositories/template-store.js";
import type { ChannelTemplateRow, PostDefaultsRow } from "../schema.js";
import { createTemplateService } from "./template-service.js";

const TENANT: TenantContext = { tenantId: "t1", botId: "b1", actorTelegramId: 1, role: "owner" };
const logger = createLogger({ level: "silent", version: "test" });
const i18n = { t: (_locale: string, key: string) => key } as unknown as I18n;

function memoryStore() {
  const templates = new Map<string, ChannelTemplateRow>();
  const defaults = new Map<string, PostDefaultsRow>();
  const keyboards: { postId: string; rows: unknown }[] = [];
  const counters: { postId: string; emojis: readonly string[] }[] = [];
  const k = (key: { channelId: string; profile: string }) => `${key.channelId}:${key.profile}`;
  const store: TemplateStore = {
    findTemplate: (key) => Promise.resolve(templates.get(k(key)) ?? null),
    upsertTemplate(key, patch) {
      const now = new Date();
      const row: ChannelTemplateRow = {
        id: "tpl",
        signature: null,
        buttons: [],
        commentsButton: false,
        reactions: [],
        trackClicks: false,
        watermark: null,
        createdAt: now,
        updatedAt: now,
        ...templates.get(k(key)),
        ...key,
        ...patch,
      } as ChannelTemplateRow;
      templates.set(k(key), row);
      return Promise.resolve(row);
    },
    findDefaults: (key) => Promise.resolve(defaults.get(k(key)) ?? null),
    upsertDefaults(key, values) {
      const row = { ...key, ...values, updatedAt: new Date() } as PostDefaultsRow;
      defaults.set(k(key), row);
      return Promise.resolve(row);
    },
    storeKeyboard(input) {
      keyboards.push({ postId: input.postId, rows: input.rows });
      return Promise.resolve();
    },
    initCounters(input) {
      counters.push({ postId: input.postId, emojis: input.emojis });
      return Promise.resolve();
    },
  };
  return { store, keyboards, counters };
}

function channel(overrides: Partial<ChannelView> = {}): ChannelView {
  return {
    id: "c1",
    tenantId: "t1",
    botId: "b1",
    number: 1,
    telegramChatId: -1001234567890,
    kind: "channel",
    title: "News",
    username: "news",
    timezone: "UTC",
    isActive: true,
    deactivatedReason: null,
    discussionChatId: -1009876,
    rights: {} as ChannelView["rights"],
    rightsCheckedAt: new Date(),
    settings: { requireErid: false },
    ...overrides,
  };
}

const content: PostContentJson = {
  version: 1,
  text: "Hello",
  entities: [],
  media: [],
  linkPreview: null,
  buttons: [],
  showCaptionAboveMedia: false,
  meta: { sourceMessageIds: [], mediaGroupId: null },
};

function setup(view: ChannelView = channel()) {
  const memory = memoryStore();
  const editMessageReplyMarkup = vi.fn(() => Promise.resolve(true));
  const service = createTemplateService({
    store: memory.store,
    posts: { validateContent: () => [] },
    channels: {
      getChannel: () => Promise.resolve(view),
      requirePermission: () => Promise.resolve(ok("owner" as const)),
    },
    directory: {
      listTenantAdminIds: () => Promise.resolve([1]),
      getUserLocale: () => Promise.resolve("en"),
    },
    getBotApi: () =>
      Promise.resolve({
        api: { editMessageReplyMarkup } as never,
        telegramBotId: 1,
        username: "bot",
      }),
    rateLimiter: { acquire: () => Promise.resolve({ ok: true }) as never },
    i18n,
    defaultLocale: "en",
    logger,
  });
  return { service, editMessageReplyMarkup, ...memory };
}

async function publish(
  s: ReturnType<typeof setup>,
  messageIds: readonly number[],
  media: PostContentJson["media"] = [],
) {
  const rendered = await s.service.renderHooks.render({
    tenantId: "t1",
    botId: "b1",
    channelId: "c1",
    postId: "p1",
    postNumber: 5,
    kind: "regular",
    content: { ...content, media },
    options: {},
    purpose: "publish",
  });
  expect(rendered.ok).toBe(true);
  await s.service.renderHooks.afterPublish({
    tenantId: "t1",
    botId: "b1",
    channelId: "c1",
    postId: "p1",
    postNumber: 5,
    kind: "regular",
    chatId: -1001234567890,
    messageIds,
  });
}

const photo = { type: "photo" as const, fileId: "f", fileUniqueId: "u" };

describe("afterPublish", () => {
  it("attaches the comments button of a public channel with a discussion group", async () => {
    const s = setup();
    await s.service.toggleComments(TENANT, "c1", "regular");
    await s.service.setReactions(TENANT, "c1", "regular", ["👍", "👎"]);
    await publish(s, [42]);

    expect(s.editMessageReplyMarkup).toHaveBeenCalledTimes(1);
    expect(s.editMessageReplyMarkup).toHaveBeenCalledWith(-1001234567890, 42, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "👍", callback_data: "rx|5|0" },
            { text: "👎", callback_data: "rx|5|1" },
          ],
          [{ text: "templates-comments-button", url: "https://t.me/news/42?comment=1" }],
        ],
      },
    });
    expect(s.keyboards).toHaveLength(1);
    expect(s.counters).toEqual([{ postId: "p1", emojis: ["👍", "👎"] }]);
  });

  it("uses the internal id link of a private channel", async () => {
    const s = setup(channel({ username: null }));
    await s.service.toggleComments(TENANT, "c1", "regular");
    await publish(s, [7]);
    const call = s.editMessageReplyMarkup.mock.calls[0] as unknown as [
      number,
      number,
      { reply_markup: { inline_keyboard: { url?: string }[][] } },
    ];
    expect(call[2].reply_markup.inline_keyboard.at(-1)?.[0]?.url).toBe(
      "https://t.me/c/1234567890/7?comment=1",
    );
  });

  it("skips an album", async () => {
    const s = setup();
    await s.service.toggleComments(TENANT, "c1", "regular");
    await publish(s, [1, 2], [photo, photo]);
    expect(s.editMessageReplyMarkup).not.toHaveBeenCalled();
    expect(s.keyboards).toEqual([]);
  });

  it("skips the comments button without a discussion chat", async () => {
    const s = setup();
    await s.service.toggleComments(TENANT, "c1", "regular");
    const noDiscussion = setup(channel({ discussionChatId: null }));
    // The template row was saved while the group was linked; copy it over.
    await noDiscussion.store.upsertTemplate(
      { tenantId: "t1", channelId: "c1", profile: "regular" },
      { commentsButton: true },
    );
    await publish(noDiscussion, [9]);
    expect(noDiscussion.editMessageReplyMarkup).not.toHaveBeenCalled();
  });

  it("refuses to turn comments on without a discussion group", async () => {
    const s = setup(channel({ discussionChatId: null }));
    const result = await s.service.toggleComments(TENANT, "c1", "regular");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.messageKey).toBe("templates-comments-no-discussion");
  });
});

describe("defaults", () => {
  it("returns the channel defaults, and mergeDefaults keeps an explicit choice", async () => {
    const s = setup();
    await s.service.setDefaults(TENANT, "c1", "regular", {
      pin: true,
      deleteAfterMinutes: 1440,
      templateEnabled: false,
    });
    const defaults = await s.service.renderHooks.defaultOptions({
      tenantId: "t1",
      channelId: "c1",
      profile: "regular",
    });
    expect(defaults).toEqual({ pin: true, deleteAfterMinutes: 1440, templateEnabled: false });
    expect(mergeDefaults({ deleteAfterMinutes: 720 }, defaults)).toEqual({
      pin: true,
      deleteAfterMinutes: 720,
      templateEnabled: false,
    });
  });

  it("rejects an out-of-range default", async () => {
    const s = setup();
    const result = await s.service.setDefaults(TENANT, "c1", "regular", { deleteAfterMinutes: 2 });
    expect(result.ok).toBe(false);
  });
});

describe("render", () => {
  it("adds the signature and template buttons; identity without a channel", async () => {
    const s = setup();
    await s.service.setSignature(TENANT, "c1", "regular", { text: "Sig", entities: [] });
    await s.service.setButtons(TENANT, "c1", "regular", [[{ text: "Go", url: "https://a.b" }]]);
    const input = {
      tenantId: "t1",
      botId: "b1",
      channelId: "c1" as string | null,
      postId: "p1",
      postNumber: 5,
      kind: "regular" as const,
      content,
      options: {},
      purpose: "preview" as const,
    };
    const rendered = await s.service.renderHooks.render(input);
    expect(rendered.ok && rendered.value.content.text).toBe("Hello\n\nSig");
    expect(rendered.ok && rendered.value.keyboard).toEqual([[{ text: "Go", url: "https://a.b" }]]);
    const bare = await s.service.renderHooks.render({ ...input, channelId: null });
    expect(bare.ok && bare.value.content).toBe(content);
  });
});
