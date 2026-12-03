export interface LatencySummary {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

/** Nearest-rank percentile of already sorted numbers; `p` is 0-100. */
export function percentile(sorted: Float64Array | number[], p: number): number {
  if (sorted.length === 0) throw new Error("percentile of empty input");
  if (p <= 0) return sorted[0] ?? 0;
  if (p >= 100) return sorted[sorted.length - 1] ?? 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? 0;
}

/** Millisecond latency summary used by the webhook flood report. */
export function summarize(latencies: Float64Array | number[]): LatencySummary {
  const sorted = Float64Array.from(latencies).sort();
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: percentile(sorted, 100),
  };
}
