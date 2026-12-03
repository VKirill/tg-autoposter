const RUBLE_SUFFIX = /(?:₽|\u0440\u0443\u0431\.?|\u0440\.?)$/iu;

/** Parses a whole-ruble amount into minor units (kopecks). */
export function parseRubles(input: string): number | null {
  let compact = input.trim().replace(RUBLE_SUFFIX, "").replace(/\s+/gu, "");
  compact = compact.replace(RUBLE_SUFFIX, "");
  if (!/^\d{1,9}$/.test(compact)) return null;
  return Number(compact) * 100;
}

/** Formats minor units without kopecks when the amount is whole. */
export function formatMoney(minor: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);
}
