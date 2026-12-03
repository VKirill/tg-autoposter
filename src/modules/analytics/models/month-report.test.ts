import { describe, expect, it } from "vitest";

import { buildMonthReport, type MonthReportInput } from "./month-report.js";

const base: MonthReportInput = {
  month: { year: 2026, month: 11 },
  today: "2026-11-15",
  snapshots: { startCandidate: null, end: null },
  posts: [],
  deals: [],
  finance: { incomeMinor: 0, expenseMinor: 0 },
};

function post(
  id: string,
  kind: "regular" | "ad",
  editorTelegramUserId: number,
): MonthReportInput["posts"][number] {
  return {
    id,
    number: Number(id.replace(/\D/g, "")) || 1,
    kind,
    editorTelegramUserId,
    publishedAt: new Date("2026-11-10T09:00:00Z"),
  };
}

describe("buildMonthReport", () => {
  it("builds a full month with snapshots before and inside it", () => {
    const report = buildMonthReport({
      ...base,
      snapshots: {
        startCandidate: { date: "2026-10-31", count: 5000 },
        end: { date: "2026-11-14", count: 5120 },
      },
      posts: [post("p1", "regular", 10), post("p2", "regular", 20), post("p3", "ad", 10)],
      deals: [{ postId: "p3", priceMinor: 1_650_000, paid: true }],
      finance: { incomeMinor: 200_000, expenseMinor: 500_000 },
    });

    expect(report).toEqual({
      membersEnd: 5120,
      growth: 120,
      posts: { total: 3, regular: 2, ad: 1 },
      editors: [
        { telegramUserId: 10, count: 2 },
        { telegramUserId: 20, count: 1 },
      ],
      adIncomeMinor: 1_650_000,
      avgPriceMinor: 1_650_000,
      unpaidMinor: 0,
      unpaidCount: 0,
      extraIncomeMinor: 200_000,
      expensesMinor: 500_000,
      profitMinor: 1_350_000,
      costPerSubscriberMinor: 4200,
    });
  });

  it("uses an in-month start snapshot when nothing exists before the month", () => {
    const report = buildMonthReport({
      ...base,
      snapshots: {
        startCandidate: { date: "2026-11-01", count: 100 },
        end: { date: "2026-11-14", count: 140 },
      },
    });
    expect(report.membersEnd).toBe(140);
    expect(report.growth).toBe(40);
  });

  it("returns null members and growth without snapshots", () => {
    const report = buildMonthReport(base);
    expect(report.membersEnd).toBeNull();
    expect(report.growth).toBeNull();
    expect(report.costPerSubscriberMinor).toBeNull();
  });

  it("returns null growth when start and end are the same snapshot date", () => {
    const report = buildMonthReport({
      ...base,
      snapshots: {
        startCandidate: { date: "2026-11-14", count: 100 },
        end: { date: "2026-11-14", count: 140 },
      },
    });
    expect(report.growth).toBeNull();
  });

  it("returns null subscriber cost for zero or negative growth", () => {
    for (const endCount of [100, 90]) {
      const report = buildMonthReport({
        ...base,
        snapshots: {
          startCandidate: { date: "2026-10-31", count: 100 },
          end: { date: "2026-11-14", count: endCount },
        },
        finance: { incomeMinor: 0, expenseMinor: 500_000 },
      });
      expect(report.costPerSubscriberMinor).toBeNull();
    }
  });

  it("mixes paid and unpaid deals and rounds the average price", () => {
    const report = buildMonthReport({
      ...base,
      posts: [post("p1", "ad", 1), post("p2", "ad", 1), post("p3", "ad", 1)],
      deals: [
        { postId: "p1", priceMinor: 100_001, paid: true },
        { postId: "p2", priceMinor: 100_000, paid: true },
        { postId: "p3", priceMinor: 80_000, paid: false },
        { postId: "missing", priceMinor: 999_999, paid: true },
      ],
    });
    expect(report.adIncomeMinor).toBe(200_001);
    expect(report.avgPriceMinor).toBe(100_001);
    expect(report.unpaidMinor).toBe(80_000);
    expect(report.unpaidCount).toBe(1);
  });

  it("returns a null average when every deal is unpaid or free", () => {
    const report = buildMonthReport({
      ...base,
      posts: [post("p1", "ad", 1), post("p2", "ad", 1)],
      deals: [
        { postId: "p1", priceMinor: 80_000, paid: false },
        { postId: "p2", priceMinor: 0, paid: true },
      ],
    });
    expect(report.adIncomeMinor).toBe(0);
    expect(report.avgPriceMinor).toBeNull();
  });

  it("groups editors by count descending with a deterministic tie order", () => {
    const report = buildMonthReport({
      ...base,
      posts: [
        post("p1", "regular", 30),
        post("p2", "regular", 10),
        post("p3", "regular", 20),
        post("p4", "regular", 10),
        post("p5", "regular", 30),
      ],
    });
    expect(report.editors).toEqual([
      { telegramUserId: 10, count: 2 },
      { telegramUserId: 30, count: 2 },
      { telegramUserId: 20, count: 1 },
    ]);
  });

  it("uses finance sums in profit", () => {
    const report = buildMonthReport({
      ...base,
      finance: { incomeMinor: 700, expenseMinor: 200 },
    });
    expect(report.extraIncomeMinor).toBe(700);
    expect(report.expensesMinor).toBe(200);
    expect(report.profitMinor).toBe(500);
  });
});
