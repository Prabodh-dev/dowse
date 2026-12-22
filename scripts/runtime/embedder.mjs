// The three ways of running the same model files that the "Runtime" measurement compares.
//
//   transformers  : @huggingface/transformers, as dowse used it in Phase 2 (Option 1)
//   onnxruntime-node : onnxruntime-node called directly, with our own tokenizing and pooling (Option 2)
//   onnxruntime-web  : onnxruntime-web (WebAssembly) in Node.js, same own code (Option 3)
//
// Everything is imported by bare name from the folder this file is copied into, so each option
// only ever sees the dependencies npm installed for it. `lib/` holds the two pure JavaScript
// modules (tokenize.mjs, pooling.mjs), copied from scripts/runtime/lib.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const OPTIONS = ['transformers', 'onnxruntime-node', 'onnxruntime-web'];
export const BATCH_SIZE = 8;

/**
 * @param {{option: string, folder: string, pooling: 'mean'|'cls', maxTokens: number,
 *          dimension: number, threads: number}} spec  `folder` is models/<key>/q8
 */
export async function loadEmbedder(spec) {
  if (spec.option === 'transformers') return loadTransformers(spec);
  if (spec.option === 'onnxruntime-node' || spec.option === 'onnxruntime-web') return loadOrt(spec);
  throw new Error(`unknown option '${spec.option}'`);
}

async function loadTransformers({ folder, pooling, maxTokens, dimension, threads }) {
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = path.dirname(folder) + path.sep;
  const extractor = await pipeline('feature-extraction', path.basename(folder), {
    dtype: 'q8',
    device: 'cpu',
    local_files_only: true,
    session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
  });
  extractor.tokenizer._tokenizerConfig.model_max_length = maxTokens;
  return {
    async embed(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const batch = await extractor(texts.slice(i, i + BATCH_SIZE), { pooling, normalize: true });
        const dim = batch.dims[1] ?? dimension;
        for (let row = 0; row < batch.dims[0]; row++) {
          out.push(batch.data.slice(row * dim, (row + 1) * dim));
        }
      }
      return out;
    },
    tokenIds(texts) {
      return texts.map((t) => {
        const encoded = extractor.tokenizer(t, { truncation: true, max_length: maxTokens });
        return Array.from(encoded.input_ids.data, Number);
      });
    },
    async close() {},
  };
}

async function loadOrt({ option, folder, pooling, maxTokens, dimension, threads }) {
  const ort = await import(option);
  const { TextTokenizer } = await import('./lib/tokenize.mjs');
  const { poolBatch } = await import('./lib/pooling.mjs');
  const tokenizer = TextTokenizer.load(folder, maxTokens);
  const modelFile = path.join(folder, 'onnx', 'model_quantized.onnx');
  let session;
  if (option === 'onnxruntime-node') {
    session = await ort.InferenceSession.create(modelFile, {
      executionProviders: ['cpu'],
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
    });
  } else {
    ort.env.wasm.numThreads = threads === 0 ? 1 : threads;
    session = await ort.InferenceSession.create(readFileSync(modelFile), {
      executionProviders: ['wasm'],
    });
  }
  const wantsTypeIds = session.inputNames.includes('token_type_ids');
  return {
    async embed(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const batch = tokenizer.batch(texts.slice(i, i + BATCH_SIZE));
        const shape = [batch.count, batch.length];
        const feeds = {
          input_ids: new ort.Tensor('int64', batch.ids, shape),
          attention_mask: new ort.Tensor('int64', batch.attentionMask, shape),
        };
        if (wantsTypeIds) feeds.token_type_ids = new ort.Tensor('int64', batch.tokenTypeIds, shape);
        const result = await session.run(feeds);
        const hidden = result[session.outputNames[0]];
        out.push(
          ...poolBatch(
            {
              hidden: hidden.data,
              batch: batch.count,
              seq: batch.length,
              dim: dimension,
              mask: batch.attentionMask,
            },
            pooling,
          ),
        );
      }
      return out;
    },
    tokenIds: (texts) => texts.map((t) => tokenizer.encode(t)),
    async close() {
      await session.release?.();
    },
  };
}
