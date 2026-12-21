// Small statistics helpers for the evaluation. No dependencies.

/** Seeded generator (mulberry32) so a bootstrap gives the same answer every time. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

/** 95% percentile bootstrap interval of the mean of `values` (resampling queries). */
export function bootstrapMean(values, { resamples = 10000, seed = 1 } = {}) {
  const next = rng(seed);
  const n = values.length;
  const means = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[Math.floor(next() * n)];
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(0.025 * resamples)], means[Math.floor(0.975 * resamples)]];
}

/**
 * Paired bootstrap of the mean difference a - b over the same queries. Returns the difference
 * and its 95% interval; an interval that contains 0 means the two systems are not distinguishable
 * on these queries.
 */
export function pairedDifference(a, b, options) {
  const diffs = a.map((x, i) => x - b[i]);
  return { diff: mean(diffs), interval: bootstrapMean(diffs, options) };
}
