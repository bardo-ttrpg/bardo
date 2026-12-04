/** Summary of one scenario's samples, in the samples' unit. */
export interface Summary {
  readonly runs: number;
  readonly median: number;
  readonly p90: number;
  readonly min: number;
  readonly max: number;
}

/** Nearest-rank percentile of `sorted` (ascending), `p` in (0, 1]. */
const rank = (sorted: readonly number[], p: number) =>
  sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? Number.NaN;

export const summarize = (samples: readonly number[]): Summary => {
  if (samples.length === 0) throw new Error("no samples to summarize");
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return {
    runs: sorted.length,
    median:
      sorted.length % 2
        ? rank(sorted, 0.5)
        : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2,
    p90: rank(sorted, 0.9),
    min: sorted[0] ?? Number.NaN,
    max: sorted[sorted.length - 1] ?? Number.NaN,
  };
};
