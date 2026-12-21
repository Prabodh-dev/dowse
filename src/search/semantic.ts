import type { Embedder } from '../embed/types.js';
import { CliError } from '../errors.js';
import { modelOf } from '../embedding.js';
import type { ChunkHit, Store } from '../store/types.js';
import { FlatIndex } from '../vector/flat.js';

export interface SemanticHit extends ChunkHit {
  /** Cosine similarity between the query and the chunk. */
  score: number;
}

/** Finds the chunks closest in meaning to the query. Reads every vector of the index model. */
export async function semanticSearch(
  store: Store,
  embedder: Embedder,
  query: string,
  options: { limit: number; pathPrefix?: string | undefined },
): Promise<SemanticHit[]> {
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
  const index = new FlatIndex(store.loadVectors(model, options.pathPrefix));
  const scored = index.search(queryVector, options.limit);
  const hits = store.chunkHits(scored.map((s) => s.id));
  const scoreById = new Map(scored.map((s) => [s.id, s.score]));
  return hits.map((h) => ({ ...h, score: scoreById.get(h.chunkId) ?? 0 }));
}
