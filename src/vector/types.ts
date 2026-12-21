export interface Scored {
  /** The chunk id. */
  id: number;
  /** Cosine similarity; higher is better. */
  score: number;
}

/**
 * Finds the vectors closest to a query. The search code only sees this interface, so the exact
 * scan in flat.ts can be replaced by an approximate index later without touching the commands.
 */
export interface VectorIndex {
  readonly size: number;
  readonly dimension: number;
  /** The best `k` entries, best first. Equal scores come out in ascending id order. */
  search(query: Float32Array, k: number): Scored[];
}

/** All vectors of one model, laid out in one block: vector i is data[i*dim .. (i+1)*dim). */
export interface VectorBlock {
  ids: number[];
  data: Float32Array;
  dimension: number;
}
