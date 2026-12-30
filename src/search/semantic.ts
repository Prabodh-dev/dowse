import type { Embedder } from '../embed/types.js';
import { CliError } from '../errors.js';
import { modelOf } from '../embedding.js';
import type { ChunkHit, Store } from '../store/types.js';
import { FlatIndex } from '../vector/flat.js';
import { chunkSnippet } from './snippet.js';
import type { ResultChunk } from './types.js';

/** Where the vector cache file is, and where to say why it was not used. */
export interface VectorCacheOptions {
  file: string;
  debug?: (line: string) => void;
}

export interface SemanticHit extends ChunkHit {
  /** Cosine similarity between the query and the chunk. */
  score: number;
}

/**
 * A query that has been embedded, against the vectors of the index loaded once. Asking for more
 * results later costs one more scan, not another embedding.
 */
export class SemanticSearcher {
  private constructor(
    private readonly store: Store,
    private readonly queryVector: Float32Array,
    private readonly index: FlatIndex,
  ) {}

  /** Embeds the query and reads every vector of the index model (optionally under a folder). */
  static async open(
    store: Store,
    embedder: Embedder,
    query: string,
    pathPrefix?: string,
    cache?: VectorCacheOptions,
  ): Promise<SemanticSearcher> {
    const model = store.getIndexModel();
    if (!model) throw new CliError('the index has no embeddings yet');
    const mine = modelOf(embedder);
    if (model.modelId !== mine.modelId || model.dtype !== mine.dtype) {
      throw new CliError(
        `the index was built with ${model.modelId} (${model.dtype}), not ${mine.modelId} (${mine.dtype})`,
      );
    }
    if (model.dim !== mine.dim) {
      throw new CliError(
        `the index has ${model.dim}-dimensional vectors but ${mine.modelId} makes ${mine.dim}. ` +
          'Run dowse index to rebuild them.',
      );
    }
    const [queryVector] = await embedder.embed([query], 'query');
    if (!queryVector) throw new CliError('the embedder returned no vector for the query');
    // Only a search over the whole index can use the cache file. The module is loaded here, not
    // at the top, so that a keyword search never imports it.
    const block =
      cache && pathPrefix === undefined
        ? (await import('../vector/cache.js')).loadVectorsCached(
            store,
            model,
            cache.file,
            cache.debug,
          )
        : store.loadVectors(model, pathPrefix);
    return new SemanticSearcher(store, queryVector, new FlatIndex(block));
  }

  /** The `depth` chunks closest to the query, best first. */
  search(depth: number): SemanticHit[] {
    const scored = this.index.search(this.queryVector, depth);
    const hits = this.store.chunkHits(scored.map((s) => s.id));
    const scoreById = new Map(scored.map((s) => [s.id, s.score]));
    return hits.map((h) => ({ ...h, score: scoreById.get(h.chunkId) ?? 0 }));
  }

  /** The same, as results that can be printed or fused. */
  chunks(depth: number): ResultChunk[] {
    return this.search(depth).map(toResult);
  }
}

export function toResult(hit: SemanticHit): ResultChunk {
  return {
    chunkId: hit.chunkId,
    rootPath: hit.rootPath,
    relPath: hit.relPath,
    absPath: hit.absPath,
    startLine: hit.startLine,
    endLine: hit.endLine,
    location: hit.location,
    score: hit.score,
    snippet: chunkSnippet(hit.text),
  };
}

/** Finds the chunks closest in meaning to the query. Reads every vector of the index model. */
export async function semanticSearch(
  store: Store,
  embedder: Embedder,
  query: string,
  options: { limit: number; pathPrefix?: string | undefined },
): Promise<SemanticHit[]> {
  const searcher = await SemanticSearcher.open(store, embedder, query, options.pathPrefix);
  return searcher.search(options.limit);
}
