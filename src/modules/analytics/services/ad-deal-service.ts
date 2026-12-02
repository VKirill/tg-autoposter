import type { Database, DbOrTx } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import {
  DomainError,
  err,
  ok,
  systemClock,
  type Clock,
  type Result,
  type TenantContext,
} from "../../../shared/index.js";
import type { ChannelsApi, ChannelSettings } from "../../channels/index.js";
import type {
  PostsApi,
  PostView,
  PublishContentTransformer,
  PublishGate,
} from "../../posts/index.js";
import { appendAdLabel, renderAdLabel, renderDefaultAdLabel } from "../models/ad-label.js";
import { adDealsRepository, type AdDealPatch } from "../repositories/ad-deals-repository.js";
import { advertisersRepository } from "../repositories/advertisers-repository.js";
import type { AdDealRow, AdLabelConfig, AdvertiserRow } from "../schema.js";

export interface AdDealView {
  readonly deal: AdDealRow;
  readonly advertiser: AdvertiserRow | null;
  readonly settings: ChannelSettings;
}

export interface AdDealStore {
  ensureForPost(
    db: DbOrTx,
    tenantId: string,
    postId: string,
    createdBy: number | null,
  ): Promise<AdDealRow>;
  byPostId(db: DbOrTx, tenantId: string, postId: string): Promise<AdDealRow | null>;
  update(
    db: DbOrTx,
    tenantId: string,
    postId: string,
    patch: AdDealPatch,
  ): Promise<AdDealRow | null>;
  deleteForPost(db: DbOrTx, tenantId: string, postId: string): Promise<boolean>;
}

export interface AdvertiserLookup {
  byId(db: DbOrTx, tenantId: string, id: string): Promise<AdvertiserRow | null>;
}

export interface AdDealServiceDeps {
  readonly db: Database;
  readonly posts: Pick<PostsApi, "findPostByNumber" | "setPostKind" | "getPostSummary">;
  readonly channels: Pick<
    ChannelsApi,
    "requirePermission" | "hasAnyPermission" | "getChannelSettings"
  >;
  readonly logger: Logger;
  readonly clock?: Clock;
  readonly deals?: AdDealStore;
  readonly advertisers?: AdvertiserLookup;
}

export interface AdDealService {
  enable(ctx: TenantContext, postNo: number): Promise<Result<void, DomainError>>;
  disable(ctx: TenantContext, postNo: number): Promise<Result<void, DomainError>>;
  setPrice(ctx: TenantContext, postNo: number, minor: number): Promise<Result<void, DomainError>>;
  setAdvertiser(
    ctx: TenantContext,
    postNo: number,
    advertiserId: string | null,
  ): Promise<Result<void, DomainError>>;
  setErid(
    ctx: TenantContext,
    postNo: number,
    erid: string | null,
  ): Promise<Result<void, DomainError>>;
  togglePaid(ctx: TenantContext, postNo: number): Promise<Result<void, DomainError>>;
  toggleLabel(ctx: TenantContext, postNo: number): Promise<Result<void, DomainError>>;
  getDealView(tenantId: string, postId: string): Promise<AdDealView | null>;
  readonly publishGate: PublishGate;
  readonly labelTransformer: PublishContentTransformer;
}

const ERID_PATTERN = /^[A-Za-z0-9]{4,64}$/;
const DEFAULT_SETTINGS: ChannelSettings = { requireErid: false };

const postNotFound = () => new DomainError("post_not_found", "posts-error-not-found");
const forbidden = () =>
  new DomainError("permission_forbidden", "channels-error-forbidden", { permission: "manage_ads" });
const invalidPrice = () => new DomainError("ad_price_invalid", "analytics-ad-price-invalid");
const invalidErid = () => new DomainError("ad_erid_invalid", "analytics-ad-erid-invalid");
const advertiserNotFound = () => new DomainError("advertiser_not_found", "common-error-not-found");

type PostLookup = NonNullable<Awaited<ReturnType<PostsApi["findPostByNumber"]>>>;

/** Advertising deal state of a post and its publish-time erid gate and label. */
export function createAdDealService(deps: AdDealServiceDeps): AdDealService {
  const log = deps.logger.child({ component: "ad-deals" });
  const clock = deps.clock ?? systemClock;
  const deals = deps.deals ?? adDealsRepository;
  const advertisers = deps.advertisers ?? advertisersRepository;

  async function authorize(
    ctx: TenantContext,
    postNo: number,
  ): Promise<Result<PostLookup, DomainError>> {
    const post = await deps.posts.findPostByNumber(ctx.tenantId, postNo);
    if (!post) return err(postNotFound());
    if (post.channelId) {
      const permitted = await deps.channels.requirePermission(ctx, post.channelId, "manage_ads");
      if (!permitted.ok) return err(permitted.error);
      return ok(post);
    }
    if (!(await deps.channels.hasAnyPermission(ctx, "manage_ads"))) return err(forbidden());
    return ok(post);
  }

  async function ensureDeal(ctx: TenantContext, postId: string): Promise<AdDealRow> {
    return deps.db.transaction((tx) =>
      deals.ensureForPost(tx, ctx.tenantId, postId, ctx.actorTelegramId),
    );
  }

  async function updateDeal(
    ctx: TenantContext,
    postNo: number,
    field: "price" | "advertiser" | "erid" | "paid" | "label",
    patch: (deal: AdDealRow) => AdDealPatch,
  ): Promise<Result<void, DomainError>> {
    const authorized = await authorize(ctx, postNo);
    if (!authorized.ok) return err(authorized.error);
    const post = authorized.value;
    const deal = await ensureDeal(ctx, post.id);
    const updated = await deals.update(deps.db, ctx.tenantId, post.id, patch(deal));
    if (!updated) return err(postNotFound());
    log.info(
      { tenantId: ctx.tenantId, botId: ctx.botId, postId: post.id, fields: [field] },
      "ad deal updated",
    );
    return ok(undefined);
  }

  async function settingsFor(tenantId: string, channelId: string | null): Promise<ChannelSettings> {
    if (!channelId) return DEFAULT_SETTINGS;
    try {
      return await deps.channels.getChannelSettings(tenantId, channelId);
    } catch {
      return DEFAULT_SETTINGS;
    }
  }

  async function viewForPost(post: PostView): Promise<{
    deal: AdDealRow | null;
    advertiser: AdvertiserRow | null;
    settings: ChannelSettings;
  }> {
    const deal = await deals.byPostId(deps.db, post.tenantId, post.id);
    const advertiser = deal?.advertiserId
      ? await advertisers.byId(deps.db, post.tenantId, deal.advertiserId)
      : null;
    const settings = await settingsFor(post.tenantId, post.channelId);
    return { deal, advertiser, settings };
  }

  const service: AdDealService = {
    async enable(ctx, postNo) {
      const authorized = await authorize(ctx, postNo);
      if (!authorized.ok) return err(authorized.error);
      const post = authorized.value;
      const changed = await deps.posts.setPostKind(ctx, post.id, "ad");
      if (!changed.ok) return changed;
      await ensureDeal(ctx, post.id);
      log.info({ tenantId: ctx.tenantId, botId: ctx.botId, postId: post.id }, "ad mark enabled");
      return ok(undefined);
    },

    async disable(ctx, postNo) {
      const authorized = await authorize(ctx, postNo);
      if (!authorized.ok) return err(authorized.error);
      const post = authorized.value;
      const changed = await deps.posts.setPostKind(ctx, post.id, "regular");
      if (!changed.ok) return changed;
      await deals.deleteForPost(deps.db, ctx.tenantId, post.id);
      log.info({ tenantId: ctx.tenantId, botId: ctx.botId, postId: post.id }, "ad mark disabled");
      return ok(undefined);
    },

    async setPrice(ctx, postNo, minor) {
      if (!Number.isSafeInteger(minor) || minor < 0) return err(invalidPrice());
      return updateDeal(ctx, postNo, "price", () => ({ priceMinor: minor }));
    },

    async setAdvertiser(ctx, postNo, advertiserId) {
      if (advertiserId !== null) {
        const advertiser = await advertisers.byId(deps.db, ctx.tenantId, advertiserId);
        if (!advertiser) return err(advertiserNotFound());
      }
      return updateDeal(ctx, postNo, "advertiser", () => ({ advertiserId }));
    },

    async setErid(ctx, postNo, erid) {
      if (erid !== null && !ERID_PATTERN.test(erid)) return err(invalidErid());
      return updateDeal(ctx, postNo, "erid", () => ({ erid }));
    },

    async togglePaid(ctx, postNo) {
      return updateDeal(ctx, postNo, "paid", (deal) => {
        const paid = !deal.paid;
        return { paid, paidAt: paid ? clock.now() : null };
      });
    },

    async toggleLabel(ctx, postNo) {
      return updateDeal(ctx, postNo, "label", (deal) => {
        const enabled = !(deal.adLabel?.enabled ?? true);
        const adLabel: AdLabelConfig = { ...deal.adLabel, enabled };
        return { adLabel };
      });
    },

    async getDealView(tenantId, postId) {
      const [deal, post] = await Promise.all([
        deals.byPostId(deps.db, tenantId, postId),
        deps.posts.getPostSummary(tenantId, postId),
      ]);
      if (!deal) return null;
      const [advertiser, settings] = await Promise.all([
        deal.advertiserId ? advertisers.byId(deps.db, tenantId, deal.advertiserId) : null,
        settingsFor(tenantId, post?.channelId ?? null),
      ]);
      return { deal, advertiser, settings };
    },

    publishGate: {
      name: "analytics-ad",
      async check({ post }) {
        if (post.kind !== "ad" || !post.channelId) return { state: "ready" };
        const [deal, settings] = await Promise.all([
          deals.byPostId(deps.db, post.tenantId, post.id),
          settingsFor(post.tenantId, post.channelId),
        ]);
        if (settings.requireErid && !deal?.erid) {
          log.warn({ postId: post.id, code: "ad_erid_missing" }, "ad publish blocked");
          return {
            state: "blocked",
            code: "ad_erid_missing",
            messageKey: "analytics-erid-required",
            params: { postNo: post.number },
          };
        }
        return { state: "ready" };
      },
    },

    labelTransformer: {
      name: "analytics-ad-label",
      async transform({ post, content }) {
        if (post.kind !== "ad") return content;
        const { deal, advertiser, settings } = await viewForPost(post);
        if (!deal || deal.adLabel.enabled !== true) return content;
        const customText = deal.adLabel.customText;
        let custom = false;
        let label: string;
        if (customText !== undefined) {
          custom = true;
          label = customText;
        } else {
          const values = {
            legalName: advertiser?.legalName ?? null,
            advertiserName: advertiser?.name ?? null,
            inn: advertiser?.inn ?? null,
            erid: deal.erid ?? null,
          };
          label = renderAdLabel(settings.adLabelTemplate, values);
          if (settings.adLabelTemplate !== undefined && label === renderDefaultAdLabel(values)) {
            log.debug({ postId: post.id }, "ad label template fallback");
          }
        }
        log.debug({ postId: post.id, custom }, "ad label appended");
        return appendAdLabel(content, label);
      },
    },
  };
  return service;
}
