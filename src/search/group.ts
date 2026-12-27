import type { ResultChunk } from './types.js';

/**
 * Keeps the first (best) chunk of every file, in order. The input must be ordered best first.
 * Files are told apart by their absolute path.
 */
export function groupByFile<T extends Pick<ResultChunk, 'absPath'>>(chunks: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const chunk of chunks) {
    if (seen.has(chunk.absPath)) continue;
    seen.add(chunk.absPath);
    out.push(chunk);
  }
  return out;
}

/**
 * Asks `fetch` for the best `depth` chunks, and for more and more of them, until `limit` files
 * (or `limit` chunks when not grouping) are known or the retriever has nothing left.
 */
export function collect<T extends Pick<ResultChunk, 'absPath'>>(
  fetch: (depth: number) => T[],
  limit: number,
  grouped: boolean,
  maxDepth = 20000,
): T[] {
  let depth = grouped ? Math.min(maxDepth, Math.max(limit * 8, 50)) : limit;
  for (;;) {
    const chunks = fetch(depth);
    const results = grouped ? groupByFile(chunks) : chunks;
    // Fewer chunks than asked for means there are no more.
    if (results.length >= limit || chunks.length < depth || depth >= maxDepth) {
      return results.slice(0, limit);
    }
    depth = Math.min(maxDepth, depth * 4);
  }
}
