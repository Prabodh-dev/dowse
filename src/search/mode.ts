import type { SearchMode } from './types.js';

/**
 * The mode `dowse search` uses when --mode is not given. Hybrid is used when a model is
 * installed and the index has embeddings; otherwise the search is a keyword search.
 * Chosen by the rule in docs/decisions/0005-hybrid-search-and-watch.md.
 */
export const DEFAULT_SEARCH_MODE: SearchMode = 'keyword';
