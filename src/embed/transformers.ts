// The only file (besides worker.ts, which uses it) that imports @huggingface/transformers. It is
// always loaded with a dynamic import(), and only when something is really embedded, so keyword
// search never loads the ONNX runtime.
import { env, pipeline } from '@huggingface/transformers';
import path from 'node:path';
import type { ModelManifest } from '../model/manifest.js';
import { modelsRoot } from '../model/installed.js';

/** Texts go to the model in batches of this size. */
export const BATCH_SIZE = 8;

export interface Extractor {
  (texts: string[]): Promise<Float32Array[]>;
}

/**
 * Loads a model from dowse's own model folder and nothing else. Remote loading is switched off,
 * so a missing file is an error instead of a download.
 */
export async function loadExtractor(
  home: string,
  manifest: ModelManifest,
  threads: number,
): Promise<Extractor> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  // Files live in <home>/models/<key>/<dtype>/. transformers looks for <localModelPath>/<name>/,
  // so the model "name" is the dtype folder.
  env.localModelPath = path.join(modelsRoot(home), manifest.key) + path.sep;
  const extractor = await pipeline('feature-extraction', manifest.dtype, {
    dtype: manifest.dtype,
    device: 'cpu',
    local_files_only: true,
    session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
  });
  // The tokenizer cuts the input at this many tokens. The model's own config says 512 for
  // these models, but they were trained on 256 and dowse follows that.
  (
    extractor.tokenizer as unknown as { _tokenizerConfig: Record<string, unknown> }
  )._tokenizerConfig['model_max_length'] = manifest.maxTokens;
  const run = extractor as unknown as (
    texts: string[],
    options: { pooling: string; normalize: boolean },
  ) => Promise<{ data: Float32Array; dims: number[] }>;

  return async (texts) => {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = await run(texts.slice(i, i + BATCH_SIZE), {
        pooling: manifest.pooling,
        normalize: true,
      });
      const dim = batch.dims[1] ?? manifest.dimension;
      for (let row = 0; row < batch.dims[0]!; row++) {
        out.push(batch.data.slice(row * dim, (row + 1) * dim));
      }
    }
    return out;
  };
}
