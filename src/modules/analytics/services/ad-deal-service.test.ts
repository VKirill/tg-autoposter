import { describe, expect, it } from "vitest";

import type { Database } from "../../../infrastructure/db/index.js";
import { createLogger } from "../../../infrastructure/logger/index.js";
import type { ChannelsApi } from "../../channels/index.js";
import type { PostsApi, PostView } from "../../posts/index.js";
import type { AdDealRow } from "../schema.js";
import { createAdDealService, type AdDealStore, type AdvertiserLookup } from "./ad-deal-service.js";

const logger = createLogger({ level: "silent", version: "test" });

function postView(patch: Partial<PostView>): PostView {
  return {
    id: "post-id",
    number: 7,
    tenantId: "tenant-id",
    botId: "bot-id",
    channelId: "channel-id",
    kind: "ad",
    profile: "ad",
    status: "scheduled",
    publishAt: null,
    publishedAt: null,
    messageIds: [],
    content: {
      version: 1,
      text: "post",
      entities: [],
      media: [],
      linkPreview: null,
      buttons: [],
      showCaptionAboveMedia: false,
      meta: { sourceMessageIds: [], mediaGroupId: null },
    },
    noteId: "note-id",
    editorTelegramUserId: 1,
    ...patch,
  };
}

function deal(erid: string | null): AdDealRow {
  return {
    id: "deal-id",
    tenantId: "tenant-id",
    postId: "post-id",
    advertiserId: null,
    priceMinor: 0,
    currency: "RUB",
    paid: false,
    paidAt: null,
    erid,
    adLabel: { enabled: true },
    createdBy: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function serviceWith(input: { erid: string | null; requireErid: boolean }) {
  const store: AdDealStore = {
    ensureForPost: () => Promise.resolve(deal(input.erid)),
    byPostId: () => Promise.resolve(deal(input.erid)),
    update: () => Promise.resolve(deal(input.erid)),
    deleteForPost: () => Promise.resolve(true),
  };
  const advertisers: AdvertiserLookup = { byId: () => Promise.resolve(null) };
  const channels = {
    requirePermission: () => Promise.resolve({ ok: true as const, value: "owner" as const }),
    hasAnyPermission: () => Promise.resolve(true),
    getChannelSettings: () => Promise.resolve({ requireErid: input.requireErid }),
  } as unknown as Pick<
    ChannelsApi,
    "requirePermission" | "hasAnyPermission" | "getChannelSettings"
  >;
  const posts = {
    findPostByNumber: () => Promise.resolve(null),
    setPostKind: () => Promise.resolve({ ok: true as const, value: undefined }),
    getPostSummary: () => Promise.resolve(null),
  } as unknown as Pick<PostsApi, "findPostByNumber" | "setPostKind" | "getPostSummary">;
  return createAdDealService({
    db: {} as Database,
    posts,
    channels,
    logger,
    deals: store,
    advertisers,
  });
}

describe("analytics ad publish gate", () => {
  it("blocks only kind=ad with required erid missing", async () => {
    const service = serviceWith({ erid: null, requireErid: true });
    await expect(
      service.publishGate.check({ post: postView({}), phase: "publish" }),
    ).resolves.toEqual({
      state: "blocked",
      code: "ad_erid_missing",
      messageKey: "analytics-erid-required",
      params: { postNo: 7 },
    });
  });

  it("is ready when erid is present", async () => {
    const service = serviceWith({ erid: "abc123", requireErid: true });
    await expect(
      service.publishGate.check({ post: postView({}), phase: "schedule" }),
    ).resolves.toEqual({ state: "ready" });
  });

  it("is ready when the channel does not require erid", async () => {
    const service = serviceWith({ erid: null, requireErid: false });
    await expect(
      service.publishGate.check({ post: postView({}), phase: "publish" }),
    ).resolves.toEqual({ state: "ready" });
  });

  it("is ready for regular posts", async () => {
    const service = serviceWith({ erid: null, requireErid: true });
    await expect(
      service.publishGate.check({
        post: postView({ kind: "regular", profile: "regular" }),
        phase: "publish",
      }),
    ).resolves.toEqual({ state: "ready" });
  });
});
