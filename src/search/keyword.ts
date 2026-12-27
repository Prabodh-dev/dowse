import type { Store } from '../store/types.js';
import { buildFtsQuery, type WordMode } from './query.js';
import type { ResultChunk } from './types.js';

/** The `depth` best chunks by BM25, best first. Empty when the query has nothing searchable. */
export function keywordChunks(
  store: Store,
  queryText: string,
  options: { words: WordMode; depth: number; pathPrefix?: string | undefined },
): ResultChunk[] {
  const fts = buildFtsQuery(queryText, options.words);
  if (fts === null) return [];
  return store.search(fts, {
    limit: options.depth,
    ...(options.pathPrefix !== undefined ? { pathPrefix: options.pathPrefix } : {}),
  });
}
