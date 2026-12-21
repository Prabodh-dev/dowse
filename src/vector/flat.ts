import { CliError } from '../errors.js';
import { TopK } from './topk.js';
import type { Scored, VectorBlock, VectorIndex } from './types.js';

/**
 * Exact search: the dot product of the query with every vector. The vectors are unit length, so
 * the dot product is the cosine similarity. Phase 0 measured this at about 18 ms for 50,000
 * vectors of 384 dimensions on one thread, which is why nothing smarter is needed yet.
 */
export class FlatIndex implements VectorIndex {
  readonly size: number;
  readonly dimension: number;
  private readonly ids: readonly number[];
  private readonly data: Float32Array;

  constructor(block: VectorBlock) {
    this.ids = block.ids;
    this.data = block.data;
    this.dimension = block.dimension;
    this.size = block.ids.length;
    if (block.data.length !== this.size * this.dimension) {
      throw new CliError('the stored vectors do not fit their dimension; re-run dowse index');
    }
  }

  search(query: Float32Array, k: number): Scored[] {
    if (query.length !== this.dimension) {
      throw new CliError(
        `the query has ${query.length} dimensions but the index has ${this.dimension}. ` +
          'The index was built with a different model; run dowse index to rebuild it.',
      );
    }
    const top = new TopK(k);
    const { data, dimension, ids } = this;
    let threshold = top.threshold;
    for (let i = 0, offset = 0; i < this.size; i++, offset += dimension) {
      let dot = 0;
      for (let d = 0; d < dimension; d++) dot += query[d]! * data[offset + d]!;
      // A score below the threshold can never enter; equal scores still need the id tie-break.
      if (dot >= threshold) {
        top.push(ids[i]!, dot);
        threshold = top.threshold;
      }
    }
    return top.toSorted();
  }
}
