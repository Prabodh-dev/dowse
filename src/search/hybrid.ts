import type { Store } from '../store/types.js';
import { reciprocalRankFusion } from './fuse.js';
import { keywordChunks } from './keyword.js';
import type { WordMode } from './query.js';
import { toResult, type SemanticSearcher } from './semantic.js';
import type { ResultChunk } from './types.js';

/** The settings the evaluation in docs/decisions/0005 selected. */
export const HYBRID = {
  /** The rank constant of reciprocal rank fusion. */
  k: 60,
  /** Whether the keyword leg needs every word or any word. */
  words: 'all' as WordMode,
  /** How many chunks each retriever contributes, at least. */
  depth: 50,
};

export interface HybridOptions {
  k?: number;
  words?: WordMode;
  /** Chunks taken from each retriever. */
  depth?: number;
  pathPrefix?: string | undefined;
}

/**
 * Fuses the keyword ranking and the semantic ranking of one query into one ranking of chunks,
 * best first. Both retrievers contribute their best `depth` chunks, and a chunk that only one of
 * them found still takes part. Each result says which rank every retriever gave it.
 */
export function hybridChunks(
  store: Store,
  semantic: SemanticSearcher,
  queryText: string,
  options: HybridOptions = {},
): ResultChunk[] {
  const k = options.k ?? HYBRID.k;
  const depth = options.depth ?? HYBRID.depth;
  const keyword = keywordChunks(store, queryText, {
    words: options.words ?? HYBRID.words,
    depth,
    pathPrefix: options.pathPrefix,
  });
  const meaning = semantic.search(depth);
  const fused = reciprocalRankFusion(
    [keyword.map((c) => c.chunkId), meaning.map((c) => c.chunkId)],
    k,
  );

  const byId = new Map<number, ResultChunk>();
  for (const hit of meaning) byId.set(hit.chunkId, toResult(hit));
  // A keyword hit carries the snippet with the matched words marked, which is better than the
  // start of the chunk.
  for (const hit of keyword) byId.set(hit.chunkId, hit);
  const out: ResultChunk[] = [];
  for (const item of fused) {
    const chunk = byId.get(item.id);
    if (!chunk) continue;
    out.push({
      ...chunk,
      score: item.score,
      ranks: { keyword: item.ranks[0] ?? null, semantic: item.ranks[1] ?? null },
    });
  }
  return out;
}
