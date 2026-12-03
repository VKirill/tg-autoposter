import { DateTime } from "luxon";

import type { Database } from "../../../infrastructure/db/index.js";
import type { Logger } from "../../../infrastructure/logger/index.js";
import { DomainError, err, ok, type Result, type TenantContext } from "../../../shared/index.js";
import type { ChannelsApi, TenantDirectory } from "../../channels/index.js";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from "../models/finance-entry-parser.js";
import { financeRepository, type FinanceSums } from "../repositories/finance-repository.js";
import type { FinanceEntryRow, FinanceKind } from "../schema.js";

export interface CreateFinanceEntryInput {
  readonly channelId: string;
  /** `YYYY-MM-DD` in the channel time zone. */
  readonly date: string;
  readonly kind: FinanceKind;
  readonly amountMinor: number;
  readonly category: string;
  readonly comment: string | null;
}

export interface FinanceServiceDeps {
  readonly db: Database;
  readonly channels: Pick<ChannelsApi, "requirePermission">;
  readonly directory: Pick<TenantDirectory, "nextTenantNumber">;
  readonly logger: Logger;
}

export interface FinanceService {
  create(
    ctx: TenantContext,
    input: CreateFinanceEntryInput,
  ): Promise<Result<FinanceEntryRow, DomainError>>;
  listMonth(
    ctx: TenantContext,
    channelId: string,
    fromDate: string,
    toDate: string,
  ): Promise<Result<FinanceEntryRow[], DomainError>>;
  remove(ctx: TenantContext, number: number): Promise<Result<void, DomainError>>;
  get(tenantId: string, number: number): Promise<FinanceEntryRow | null>;
  sums(tenantId: string, channelId: string, fromDate: string, toDate: string): Promise<FinanceSums>;
}

const invalidEntry = () => new DomainError("finance_entry_invalid", "analytics-finance-invalid");

function validDate(date: string): boolean {
  return DateTime.fromISO(date, { zone: "utc" }).isValid && /^\d{4}-\d{2}-\d{2}$/u.test(date);
}

function validCategory(kind: FinanceKind, category: string): boolean {
  const categories: readonly string[] = kind === "expense" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
  return categories.includes(category);
}

/** Quick income/expense entries of one channel. */
export function createFinanceService(deps: FinanceServiceDeps): FinanceService {
  const log = deps.logger.child({ component: "finance" });

  return {
    async create(ctx, input) {
      const permitted = await deps.channels.requirePermission(ctx, input.channelId, "manage_ads");
      if (!permitted.ok) return err(permitted.error);
      if (
        !validDate(input.date) ||
        !Number.isSafeInteger(input.amountMinor) ||
        input.amountMinor <= 0 ||
        input.amountMinor > 10_000_000_000 ||
        !validCategory(input.kind, input.category) ||
        input.category.trim() === "" ||
        input.category.length > 50 ||
        (input.comment !== null && input.comment.length > 200)
      ) {
        return err(invalidEntry());
      }

      const row = await deps.db.transaction(async (tx) => {
        const number = await deps.directory.nextTenantNumber(tx, ctx.tenantId, "finance_entry");
        return financeRepository.insert(tx, {
          tenantId: ctx.tenantId,
          number,
          channelId: input.channelId,
          date: input.date,
          kind: input.kind,
          amountMinor: input.amountMinor,
          category: input.category,
          comment: input.comment,
          createdBy: ctx.actorTelegramId,
        });
      });
      log.info(
        { tenantId: ctx.tenantId, number: row.number, kind: row.kind },
        "finance entry created",
      );
      return ok(row);
    },

    async listMonth(ctx, channelId, fromDate, toDate) {
      const permitted = await deps.channels.requirePermission(ctx, channelId, "view_stats");
      if (!permitted.ok) return err(permitted.error);
      return ok(
        await financeRepository.listForMonth(deps.db, ctx.tenantId, channelId, fromDate, toDate),
      );
    },

    async remove(ctx, number) {
      const existing = await financeRepository.byNumber(deps.db, ctx.tenantId, number);
      if (!existing) return ok(undefined);
      const permitted = await deps.channels.requirePermission(
        ctx,
        existing.channelId,
        "manage_ads",
      );
      if (!permitted.ok) return err(permitted.error);
      const deleted = await financeRepository.delete(deps.db, ctx.tenantId, number);
      if (deleted) {
        log.info({ tenantId: ctx.tenantId, number, kind: existing.kind }, "finance entry deleted");
      }
      return ok(undefined);
    },

    get(tenantId, number) {
      return financeRepository.byNumber(deps.db, tenantId, number);
    },

    sums(tenantId, channelId, fromDate, toDate) {
      return financeRepository.sums(deps.db, tenantId, channelId, fromDate, toDate);
    },
  };
}
