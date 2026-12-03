export interface ParsedFinanceEntry {
  readonly amountMinor: number;
  readonly comment: string | null;
}

export const EXPENSE_CATEGORIES = ["ads", "content", "tools", "other"] as const;
export const INCOME_CATEGORIES = ["ads_outside", "services", "donations", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export type IncomeCategory = (typeof INCOME_CATEGORIES)[number];

const ENTRY =
  /^\s*(\d[\d \u00a0]{0,11})(?:[.,](\d{1,2}))?\s*(?:(₽|\u0440\u0443\u0431\.?|\u0440\.?)(?=\s|$))?\s*(.*)$/iu;
const MAX_RUBLES = 100_000_000;
const COMMENT_MAX = 200;

/**
 * Parses quick finance input such as `16 500,50 ₽ donation`.
 * Amounts are rubles and return in minor units (kopecks).
 */
export function parseFinanceEntry(text: string): ParsedFinanceEntry | null {
  const match = ENTRY.exec(text);
  if (!match) return null;
  const [, grouped = "", cents, _currency, rawComment = ""] = match;

  // A digit right after the bounded amount means the amount itself was longer;
  // otherwise the regex would silently split it into an amount plus a numeric comment.
  if (/^\d/u.test(rawComment)) return null;
  const digits = grouped.replace(/[\s\u00a0]/gu, "");
  if (!/^\d{1,9}$/u.test(digits)) return null;
  const rubles = Number(digits);
  if (!Number.isSafeInteger(rubles) || rubles < 1 || rubles > MAX_RUBLES) return null;
  const centsValue = cents ? Number(cents.padEnd(2, "0")) : 0;
  if (rubles === MAX_RUBLES && centsValue > 0) return null;

  const minor = rubles * 100 + centsValue;
  if (!Number.isSafeInteger(minor)) return null;
  const trimmed = rawComment.trim();
  const comment = trimmed === "" ? null : trimmed.slice(0, COMMENT_MAX);
  return { amountMinor: minor, comment };
}
