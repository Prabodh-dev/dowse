import type { Embedder } from './embed/types.js';
import { CliError } from './errors.js';
import type { IndexModel, Store } from './store/types.js';

/** Chunks are embedded and stored in groups of this size, one transaction per group. */
export const EMBED_BATCH = 64;

export function modelOf(embedder: Embedder): IndexModel {
  return { modelId: embedder.modelId, dtype: embedder.dtype, dim: embedder.dimension };
}

export interface EmbedProgress {
  done: number;
  total: number;
  /** Chunks per second so far, 0 until the first group is finished. */
  rate: number;
}

export interface EmbedResult {
  embedded: number;
  /** True if the run stopped early because of the abort signal. */
  interrupted: boolean;
  millis: number;
}

/**
 * Gives a vector to every chunk that has none. Each group is written in its own transaction, so
 * stopping at any moment (an error, Ctrl+C, a power cut) leaves only whole groups behind, and the
 * next run picks up exactly the chunks that are still missing.
 */
export async function embedMissing(
  store: Store,
  embedder: Embedder,
  options: {
    signal?: AbortSignal | undefined;
    onProgress?: ((progress: EmbedProgress) => void) | undefined;
    batch?: number;
  } = {},
): Promise<EmbedResult> {
  const model = modelOf(embedder);
  const batch = options.batch ?? EMBED_BATCH;
  const total = store.stats().missing;
  const started = Date.now();
  let done = 0;
  while (done < total) {
    if (options.signal?.aborted)
      return { embedded: done, interrupted: true, millis: Date.now() - started };
    const chunks = store.chunksMissingVectors(batch);
    if (chunks.length === 0) break;
    const vectors = await embedder.embed(
      chunks.map((c) => c.text),
      'document',
    );
    if (vectors.length !== chunks.length) {
      throw new CliError(
        `the embedder returned ${vectors.length} vectors for ${chunks.length} texts`,
      );
    }
    store.writeVectors(
      model,
      chunks.map((c, i) => ({ chunkId: c.id, vector: vectors[i]! })),
    );
    done += chunks.length;
    const seconds = (Date.now() - started) / 1000;
    options.onProgress?.({ done, total, rate: seconds > 0 ? done / seconds : 0 });
  }
  return { embedded: done, interrupted: false, millis: Date.now() - started };
}
