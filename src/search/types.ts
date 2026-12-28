import type { Location } from '../extract/types.js';

/** One matching passage, whichever way it was found. */
export interface ResultChunk {
  chunkId: number;
  rootPath: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  /** Where in the file: lines, a page, or a heading path. */
  location: Location;
  /** Higher is better. BM25, cosine similarity or the fused score, depending on the mode. */
  score: number;
  /** Text to show. Matched words, when there are any, sit between \u0001 and \u0002. */
  snippet: string;
  /** Hybrid search only: the 1-based rank each retriever gave this chunk, or null. */
  ranks?: { keyword: number | null; semantic: number | null };
}

export type SearchMode = 'keyword' | 'semantic' | 'hybrid';
export const SEARCH_MODES: readonly SearchMode[] = ['keyword', 'semantic', 'hybrid'];
