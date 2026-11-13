// Summary statistics of a deviation field.

export interface DeviationStats {
  count: number;
  rms: number;
  mean: number;
  min: number;
  max: number;
  /** 95th percentile of |deviation|. */
  p95: number;
  /** Share (0–100) within ±tolerance. */
  withinPct: number;
  /** Share above +tolerance (the model is short of the target: material missing). */
  missingPct: number;
  /** Share below −tolerance (the model overshoots: excess material). */
  excessPct: number;
}

export function summarize(values: ArrayLike<number>, tolerance: number): DeviationStats {
  const n = values.length;
  if (n === 0) return { count: 0, rms: 0, mean: 0, min: 0, max: 0, p95: 0, withinPct: 0, missingPct: 0, excessPct: 0 };
  let sum = 0, sq = 0, min = Infinity, max = -Infinity, within = 0, missing = 0, excess = 0;
  const abs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = values[i];
    sum += v;
    sq += v * v;
    if (v < min) min = v;
    if (v > max) max = v;
    if (v > tolerance) missing++;
    else if (v < -tolerance) excess++;
    else within++;
    abs[i] = Math.abs(v);
  }
  abs.sort();
  return {
    count: n,
    rms: Math.sqrt(sq / n),
    mean: sum / n,
    min,
    max,
    p95: abs[Math.min(n - 1, Math.floor(0.95 * n))],
    withinPct: (100 * within) / n,
    missingPct: (100 * missing) / n,
    excessPct: (100 * excess) / n,
  };
}

/** Counts per bin over [lo, hi]; values outside land in the end bins. */
export function histogram(values: ArrayLike<number>, bins: number, lo: number, hi: number): number[] {
  const out = new Array<number>(bins).fill(0);
  const span = hi - lo || 1;
  for (let i = 0; i < values.length; i++) {
    const b = Math.floor(((values[i] - lo) / span) * bins);
    out[Math.max(0, Math.min(bins - 1, b))]++;
  }
  return out;
}
