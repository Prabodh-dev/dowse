// Statistics for timing runs. Percentiles use linear interpolation between the two nearest
// ranks (the method of NumPy's default and of most spreadsheets).

/** The value below which `p` percent (0 to 100) of the numbers fall. */
export function percentile(values, p) {
  if (values.length === 0) throw new Error('no values');
  const sorted = [...values].sort((a, b) => a - b);
  const position = (p / 100) * (sorted.length - 1);
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

export const median = (values) => percentile(values, 50);

/** The share of the median that the interquartile range may reach before a result is unstable. */
export const UNSTABLE_IQR_SHARE = 0.2;

/** Median, p95, minimum, maximum, count, interquartile range and the instability flag. */
export function summarize(values) {
  const med = median(values);
  const iqr = percentile(values, 75) - percentile(values, 25);
  return {
    n: values.length,
    median: med,
    p95: percentile(values, 95),
    min: Math.min(...values),
    max: Math.max(...values),
    iqr,
    unstable: iqr > UNSTABLE_IQR_SHARE * med,
  };
}

/** Rounds to a given number of decimals (for JSON that people read). */
export const round = (x, digits = 1) => Number(x.toFixed(digits));
