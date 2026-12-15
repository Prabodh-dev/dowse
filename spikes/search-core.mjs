// Brute-force top-k by dot product over a flat Float32Array of unit vectors.
export function topK(data, dims, start, end, query, k) {
  const scores = new Float32Array(k).fill(-Infinity);
  const ids = new Int32Array(k).fill(-1);
  let worst = -Infinity;
  for (let i = start; i < end; i++) {
    const o = i * dims;
    let s = 0;
    for (let d = 0; d < dims; d++) s += data[o + d] * query[d];
    if (s <= worst) continue;
    // Replace the current worst entry, then find the new worst.
    let wi = 0;
    for (let j = 1; j < k; j++) if (scores[j] < scores[wi]) wi = j;
    scores[wi] = s;
    ids[wi] = i;
    worst = scores[0];
    for (let j = 1; j < k; j++) if (scores[j] < worst) worst = scores[j];
  }
  const out = [];
  for (let j = 0; j < k; j++) if (ids[j] >= 0) out.push({ index: ids[j], score: scores[j] });
  return out.sort((a, b) => b.score - a.score);
}
