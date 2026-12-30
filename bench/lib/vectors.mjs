// Larger vector sets made from the real ones: a real vector is picked at random, a small
// random perturbation is added, and the result is scaled to unit length. These vectors are
// DERIVED. The time of an exact scan does not depend on their values; the recall of an
// approximate index would.
import { gaussian, rng as seeded } from './rng.mjs';

/** How long the added noise is, as a fraction of the (unit) length of the vector. */
export const NOISE_NORM = 0.15;

/** Writes the normalised sum of `base` and noise of length `noiseNorm` into `out`. */
export function perturbInto(out, base, normal, noiseNorm = NOISE_NORM) {
  const dim = base.length;
  const scale = noiseNorm / Math.sqrt(dim);
  let norm = 0;
  for (let d = 0; d < dim; d++) {
    out[d] = base[d] + scale * normal();
    norm += out[d] * out[d];
  }
  norm = Math.sqrt(norm);
  for (let d = 0; d < dim; d++) out[d] /= norm;
  return out;
}

/**
 * A generator of `count` derived vectors from `baseData` (vectors of `dim` numbers, one after
 * the other). The same seed gives the same vectors.
 */
export function* derivedVectors({ baseData, dim, count, seed, noiseNorm = NOISE_NORM }) {
  const baseCount = baseData.length / dim;
  if (!Number.isInteger(baseCount) || baseCount === 0) throw new Error('no base vectors');
  const next = seeded(seed);
  const normal = gaussian(next);
  for (let i = 0; i < count; i++) {
    const pick = Math.floor(next() * baseCount);
    const vector = new Float32Array(dim);
    perturbInto(vector, baseData.subarray(pick * dim, (pick + 1) * dim), normal, noiseNorm);
    yield vector;
  }
}
