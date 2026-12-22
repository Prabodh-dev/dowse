// Turns the per-token output of the model into one vector per text. Used by the onnxruntime
// prototypes of the runtime measurement (scripts/runtime), which do not have transformers.js to do
// it for them.
//
// The model returns, for each text of a batch, a matrix of `seq` rows (one per token) and `dim`
// columns. `mean` averages the rows of the real tokens (padding rows are left out), `cls` takes
// the first row. Either way the result is scaled to length 1, so the dot product of two vectors is
// their cosine similarity.

/** Scales a vector to length 1 in place. A vector of zeros stays zero. */
export function l2Normalize(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  const norm = Math.sqrt(sum);
  if (norm > 0) {
    for (let i = 0; i < vector.length; i++) vector[i] = vector[i] / norm;
  }
  return vector;
}

/**
 * One unit-length vector per text of the batch.
 *
 * @param {{hidden: Float32Array, batch: number, seq: number, dim: number,
 *          mask: ArrayLike<number|bigint>}} input  `hidden` is row-major batch x seq x dim; `mask`
 *          has batch x seq values, 1 for a real token and 0 for padding
 * @param {'mean'|'cls'} pooling
 * @returns {Float32Array[]}
 */
export function poolBatch(input, pooling) {
  const { hidden, batch, seq, dim, mask } = input;
  if (hidden.length !== batch * seq * dim) {
    throw new Error(
      `model output has ${hidden.length} values, expected ${batch} x ${seq} x ${dim}`,
    );
  }
  const out = [];
  for (let b = 0; b < batch; b++) {
    const base = b * seq * dim;
    const vector = new Float32Array(dim);
    if (pooling === 'cls') {
      vector.set(hidden.subarray(base, base + dim));
    } else {
      // Sums in double precision, so the order of the rows does not matter in the last digits.
      const sums = new Float64Array(dim);
      let count = 0;
      for (let t = 0; t < seq; t++) {
        if (Number(mask[b * seq + t]) === 0) continue;
        count++;
        const row = base + t * dim;
        for (let d = 0; d < dim; d++) sums[d] += hidden[row + d];
      }
      const divisor = Math.max(count, 1);
      for (let d = 0; d < dim; d++) vector[d] = sums[d] / divisor;
    }
    out.push(l2Normalize(vector));
  }
  return out;
}
