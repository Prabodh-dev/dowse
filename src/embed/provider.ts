import { CliError } from '../errors.js';
import { findInstalled } from '../model/installed.js';
import { MODELS, isModelKey, type ModelManifest } from '../model/manifest.js';
import type { EmbedKind, Embedder, EmbedderProvider, OpenOptions } from './types.js';

/** Search queries are cut at this many characters before they reach the tokenizer. */
export const MAX_QUERY_CHARS = 2000;

function manifestFor(key: string): ModelManifest {
  if (!isModelKey(key)) throw new CliError(`unknown model '${key}'`);
  return MODELS[key];
}

export function notInstalledMessage(key: string): string {
  return `the embedding model '${key}' is not installed. Run: dowse model download --model ${key}`;
}

/** Wraps the model's query prefix and character cap around a function that embeds batches. */
class ModelEmbedder implements Embedder {
  readonly modelId: string;
  readonly dtype: string;
  readonly dimension: number;

  constructor(
    private readonly manifest: ModelManifest,
    private readonly runBatches: (batches: string[][]) => Promise<Float32Array[][]>,
    private readonly batchSize: number,
    private readonly stop: () => Promise<void>,
  ) {
    this.modelId = manifest.key;
    this.dtype = manifest.dtype;
    this.dimension = manifest.dimension;
  }

  async embed(texts: readonly string[], kind: EmbedKind = 'document'): Promise<Float32Array[]> {
    const prefix = kind === 'query' ? this.manifest.queryPrefix : '';
    const prepared = texts.map(
      (t) => prefix + (kind === 'query' ? t.slice(0, MAX_QUERY_CHARS) : t),
    );
    const batches: string[][] = [];
    for (let i = 0; i < prepared.length; i += this.batchSize) {
      batches.push(prepared.slice(i, i + this.batchSize));
    }
    return (await this.runBatches(batches)).flat();
  }

  close(): Promise<void> {
    return this.stop();
  }
}

/** The provider used by the real program: models come from DOWSE_HOME/models. */
export function defaultProvider(home: string): EmbedderProvider {
  return {
    isInstalled: (key) => isModelKey(key) && findInstalled(home, MODELS[key]) !== undefined,

    async open(key: string, options: OpenOptions): Promise<Embedder> {
      const manifest = manifestFor(key);
      if (!findInstalled(home, manifest)) throw new CliError(notInstalledMessage(key));
      // The native runtime is only loaded here, on demand.
      if (options.workers <= 0) {
        const { loadExtractor, BATCH_SIZE } = await import('./transformers.js');
        const extract = await loadExtractor(home, manifest, 0);
        return new ModelEmbedder(
          manifest,
          async (batches) => {
            const out: Float32Array[][] = [];
            for (const batch of batches) out.push(await extract(batch));
            return out;
          },
          BATCH_SIZE,
          () => Promise.resolve(),
        );
      }
      const { WorkerPool } = await import('./pool.js');
      const pool = await WorkerPool.start(
        new URL('./worker.js', import.meta.url),
        options.workers,
        {
          home,
          manifest,
        },
      );
      return new ModelEmbedder(
        manifest,
        (batches) => pool.run(batches),
        8,
        () => pool.close(),
      );
    },
  };
}
