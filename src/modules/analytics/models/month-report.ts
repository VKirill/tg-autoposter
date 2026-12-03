export interface PublishedPostSummary {
  readonly id: string;
  readonly number: number;
  readonly kind: "regular" | "ad";
  readonly editorTelegramUserId: number;
  readonly publishedAt: Date;
}

export interface MonthReportInput {
  readonly month: { readonly year: number; readonly month: number };
  /** `YYYY-MM-DD` in the channel time zone. */
  readonly today: string;
  readonly snapshots: {
    readonly startCandidate: { date: string; count: number } | null;
    readonly end: { date: string; count: number } | null;
  };
  readonly posts: readonly PublishedPostSummary[];
  readonly deals: readonly {
    readonly postId: string;
    readonly priceMinor: number;
    readonly paid: boolean;
  }[];
  readonly finance: { readonly incomeMinor: number; readonly expenseMinor: number };
}

export interface ChannelMonthReport {
  readonly membersEnd: number | null;
  readonly growth: number | null;
  readonly posts: { readonly total: number; readonly regular: number; readonly ad: number };
  readonly editors: readonly { readonly telegramUserId: number; readonly count: number }[];
  readonly adIncomeMinor: number;
  readonly avgPriceMinor: number | null;
  readonly unpaidMinor: number;
  readonly unpaidCount: number;
  readonly extraIncomeMinor: number;
  readonly expensesMinor: number;
  readonly profitMinor: number;
  readonly costPerSubscriberMinor: number | null;
}

/**
 * Pure monthly-report arithmetic. The service supplies rows already limited to
 * the month in the channel time zone; the model owns every count and sum.
 */
export function buildMonthReport(input: MonthReportInput): ChannelMonthReport {
  const membersEnd = input.snapshots.end?.count ?? null;
  const start = input.snapshots.startCandidate;
  const end = input.snapshots.end;
  const growth = start && end && start.date !== end.date ? end.count - start.count : null;

  let regular = 0;
  let ad = 0;
  const editors = new Map<number, number>();
  for (const post of input.posts) {
    if (post.kind === "ad") ad += 1;
    else regular += 1;
    editors.set(post.editorTelegramUserId, (editors.get(post.editorTelegramUserId) ?? 0) + 1);
  }

  const adPostIds = new Set(
    input.posts.filter((post) => post.kind === "ad").map((post) => post.id),
  );
  let adIncomeMinor = 0;
  let paidPricedCount = 0;
  let unpaidMinor = 0;
  let unpaidCount = 0;
  for (const deal of input.deals) {
    if (!adPostIds.has(deal.postId)) continue;
    if (deal.paid) {
      adIncomeMinor += deal.priceMinor;
      if (deal.priceMinor > 0) paidPricedCount += 1;
    } else if (deal.priceMinor > 0) {
      unpaidMinor += deal.priceMinor;
      unpaidCount += 1;
    }
  }

  const extraIncomeMinor = input.finance.incomeMinor;
  const expensesMinor = input.finance.expenseMinor;
  const profitMinor = adIncomeMinor + extraIncomeMinor - expensesMinor;

  return {
    membersEnd,
    growth,
    posts: { total: input.posts.length, regular, ad },
    editors: [...editors]
      .map(([telegramUserId, count]) => ({ telegramUserId, count }))
      .sort((a, b) => b.count - a.count || a.telegramUserId - b.telegramUserId),
    adIncomeMinor,
    avgPriceMinor: paidPricedCount > 0 ? Math.round(adIncomeMinor / paidPricedCount) : null,
    unpaidMinor,
    unpaidCount,
    extraIncomeMinor,
    expensesMinor,
    profitMinor,
    costPerSubscriberMinor:
      growth !== null && growth > 0 ? Math.round(expensesMinor / 100 / growth) * 100 : null,
  };
}
