import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { DomainError, err, ok, type Result, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, TenantDirectory } from "../../channels/index.js";
import type { PostsApi } from "../../posts/index.js";
import { isValidInn } from "../models/inn.js";
import { adDealsRepository } from "../repositories/ad-deals-repository.js";
import {
  advertisersRepository,
  type AdvertiserTotals,
} from "../repositories/advertisers-repository.js";
import type { AdvertiserRow } from "../schema.js";

export const ADVERTISER_PAGE_SIZE = 10;

export interface CreateAdvertiserInput {
  readonly name: string;
  readonly legalName?: string | null;
  readonly inn?: string | null;
  readonly contact?: string | null;
  readonly notes?: string | null;
}

export type AdvertiserField = "name" | "legalName" | "inn" | "contact" | "notes";

export interface AdvertiserListItem {
  readonly advertiser: AdvertiserRow;
  readonly totals: AdvertiserTotals;
}

export interface AdvertiserListPage {
  readonly items: readonly AdvertiserListItem[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

export interface AdvertiserDealLine {
  readonly postNumber: number | null;
  readonly publishedAt: Date | null;
  readonly timezone: string;
  readonly priceMinor: number;
  readonly currency: string;
  readonly paid: boolean;
}

export interface AdvertiserCard {
  readonly advertiser: AdvertiserRow;
  readonly totals: AdvertiserTotals;
  readonly deals: readonly AdvertiserDealLine[];
}

export interface AdvertiserServiceDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "hasAnyPermission" | "getChannel">;
  readonly posts: Pick<PostsApi, "getPostSummary">;
  readonly directory: Pick<TenantDirectory, "nextTenantNumber">;
  readonly logger: Logger;
}

export interface AdvertiserService {
  create(
    ctx: TenantContext,
    input: CreateAdvertiserInput,
  ): Promise<Result<AdvertiserRow, DomainError>>;
  update(
    ctx: TenantContext,
    advertiserNo: number,
    field: AdvertiserField,
    value: string | null,
  ): Promise<Result<AdvertiserRow, DomainError>>;
  remove(ctx: TenantContext, advertiserNo: number): Promise<Result<void, DomainError>>;
  listPage(ctx: TenantContext, page: number): Promise<Result<AdvertiserListPage, DomainError>>;
  card(ctx: TenantContext, advertiserNo: number): Promise<Result<AdvertiserCard, DomainError>>;
  recent(ctx: TenantContext, limit: number): Promise<Result<AdvertiserRow[], DomainError>>;
}

const forbidden = () =>
  new DomainError("permission_forbidden", "channels-error-forbidden", { permission: "manage_ads" });
const notFound = () => new DomainError("advertiser_not_found", "common-error-not-found");
const invalid = () => new DomainError("advertiser_invalid", "analytics-advertiser-invalid");
const invalidInn = () => new DomainError("ad_inn_invalid", "analytics-inn-invalid");

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function validateInput(input: CreateAdvertiserInput): Result<CreateAdvertiserInput, DomainError> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 100) return err(invalid());
  const legalName = clean(input.legalName);
  if (legalName !== null && legalName.length > 200) return err(invalid());
  const inn = clean(input.inn);
  if (inn !== null && !isValidInn(inn)) return err(invalidInn());
  const contact = clean(input.contact);
  if (contact !== null && contact.length > 200) return err(invalid());
  const notes = clean(input.notes);
  if (notes !== null && notes.length > 500) return err(invalid());
  return ok({ name, legalName, inn, contact, notes });
}

function validateField(field: AdvertiserField, value: string | null) {
  if (field === "name") {
    const name = value?.trim() ?? "";
    return name.length >= 1 && name.length <= 100 ? ok({ name }) : err(invalid());
  }
  const cleaned = clean(value);
  if (field === "legalName" && (cleaned === null || cleaned.length <= 200)) {
    return ok({ legalName: cleaned });
  }
  if (field === "inn") {
    if (cleaned === null) return ok({ inn: null });
    return isValidInn(cleaned) ? ok({ inn: cleaned }) : err(invalidInn());
  }
  if (field === "contact" && (cleaned === null || cleaned.length <= 200)) {
    return ok({ contact: cleaned });
  }
  if (field === "notes" && (cleaned === null || cleaned.length <= 500)) {
    return ok({ notes: cleaned });
  }
  return err(invalid());
}

function emptyTotals(advertiserId: string): AdvertiserTotals {
  return { advertiserId, deals: 0, paidMinor: 0, unpaidMinor: 0 };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

/** Tenant-wide advertiser mini-CRM. */
export function createAdvertiserService(deps: AdvertiserServiceDeps): AdvertiserService {
  const log = deps.logger.child({ component: "advertisers" });

  async function authorize(ctx: TenantContext): Promise<Result<void, DomainError>> {
    if (!(await deps.channels.hasAnyPermission(ctx, "manage_ads"))) return err(forbidden());
    return ok(undefined);
  }

  async function totalsById(
    tenantId: string,
    rows: readonly AdvertiserRow[],
  ): Promise<Map<string, AdvertiserTotals>> {
    const totals = await advertisersRepository.totals(
      deps.db,
      tenantId,
      rows.map((row) => row.id),
    );
    return new Map(totals.map((row) => [row.advertiserId, row]));
  }

  return {
    async create(ctx, input) {
      const permitted = await authorize(ctx);
      if (!permitted.ok) return permitted;
      const valid = validateInput(input);
      if (!valid.ok) return valid;

      let row: AdvertiserRow | null = null;
      for (let attempt = 0; attempt < 2 && row === null; attempt += 1) {
        try {
          row = await deps.db.transaction(async (tx) => {
            const number = await deps.directory.nextTenantNumber(tx, ctx.tenantId, "advertiser");
            return advertisersRepository.insert(tx, {
              tenantId: ctx.tenantId,
              number,
              name: valid.value.name,
              legalName: valid.value.legalName ?? null,
              inn: valid.value.inn ?? null,
              contact: valid.value.contact ?? null,
              notes: valid.value.notes ?? null,
              createdBy: ctx.actorTelegramId,
            });
          });
        } catch (error) {
          if (!isUniqueViolation(error) || attempt === 1) throw error;
        }
      }
      if (!row) return err(invalid());
      log.info(
        { tenantId: ctx.tenantId, botId: ctx.botId, advertiserId: row.id },
        "advertiser created",
      );
      return ok(row);
    },

    async update(ctx, advertiserNo, field, value) {
      const permitted = await authorize(ctx);
      if (!permitted.ok) return err(permitted.error);
      const patch = validateField(field, value);
      if (!patch.ok) return err(patch.error);
      const existing = await advertisersRepository.byNumber(deps.db, ctx.tenantId, advertiserNo);
      if (!existing) return err(notFound());
      const row = await advertisersRepository.update(
        deps.db,
        ctx.tenantId,
        existing.id,
        patch.value,
      );
      if (!row) return err(notFound());
      log.info(
        { tenantId: ctx.tenantId, botId: ctx.botId, advertiserId: row.id },
        "advertiser updated",
      );
      return ok(row);
    },

    async remove(ctx, advertiserNo) {
      const permitted = await authorize(ctx);
      if (!permitted.ok) return err(permitted.error);
      const existing = await advertisersRepository.byNumber(deps.db, ctx.tenantId, advertiserNo);
      if (!existing) return err(notFound());
      await advertisersRepository.delete(deps.db, ctx.tenantId, existing.id);
      log.info(
        { tenantId: ctx.tenantId, botId: ctx.botId, advertiserId: existing.id },
        "advertiser deleted",
      );
      return ok(undefined);
    },

    async listPage(ctx, page) {
      const permitted = await authorize(ctx);
      if (!permitted.ok) return err(permitted.error);
      const total = await advertisersRepository.count(deps.db, ctx.tenantId);
      const pages = Math.max(1, Math.ceil(total / ADVERTISER_PAGE_SIZE));
      const current = Math.min(Math.max(page, 0), pages - 1);
      const rows = await advertisersRepository.listPage(
        deps.db,
        ctx.tenantId,
        current * ADVERTISER_PAGE_SIZE,
        ADVERTISER_PAGE_SIZE,
      );
      const totals = await totalsById(ctx.tenantId, rows);
      return ok({
        items: rows.map((advertiser) => ({
          advertiser,
          totals: totals.get(advertiser.id) ?? emptyTotals(advertiser.id),
        })),
        total,
        page: current,
        pages,
      });
    },

    async card(ctx, advertiserNo) {
      const permitted = await authorize(ctx);
      if (!permitted.ok) return err(permitted.error);
      const advertiser = await advertisersRepository.byNumber(deps.db, ctx.tenantId, advertiserNo);
      if (!advertiser) return err(notFound());
      const totalsMap = await totalsById(ctx.tenantId, [advertiser]);
      const deals = await adDealsRepository.listForAdvertiser(
        deps.db,
        ctx.tenantId,
        advertiser.id,
        10,
      );
      const lines = await Promise.all(
        deals.map(async (deal) => {
          const post = await deps.posts.getPostSummary(ctx.tenantId, deal.postId);
          const channel = post?.channelId
            ? await deps.channels.getChannel({ tenantId: ctx.tenantId }, post.channelId)
            : null;
          return {
            postNumber: post?.number ?? null,
            publishedAt: post?.publishedAt ?? post?.publishAt ?? null,
            timezone: channel?.timezone ?? "UTC",
            priceMinor: deal.priceMinor,
            currency: deal.currency,
            paid: deal.paid,
          };
        }),
      );
      return ok({
        advertiser,
        totals: totalsMap.get(advertiser.id) ?? emptyTotals(advertiser.id),
        deals: lines,
      });
    },

    async recent(ctx, limit) {
      const permitted = await authorize(ctx);
      if (!permitted.ok) return err(permitted.error);
      return ok(await advertisersRepository.recent(deps.db, ctx.tenantId, limit));
    },
  };
}
