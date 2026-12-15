// worker_threads worker: loads one single-threaded pipeline, then embeds the shard it is given.
import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline } from '@huggingface/transformers';
import { peakRssMiB } from './lib.mjs';

const { modelId, dtype, cacheDir, pooling, maxLength } = workerData;
env.cacheDir = cacheDir;
env.allowRemoteModels = false;

const pipe = await pipeline('feature-extraction', modelId, {
  dtype,
  device: 'cpu',
  session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
});
pipe.tokenizer._tokenizerConfig.model_max_length = maxLength;
await pipe(['warm up the session with a short text'], { pooling, normalize: true });
parentPort.postMessage({ type: 'ready' });

parentPort.on('message', async (msg) => {
  if (msg.type !== 'run') return;
  const out = [];
  for (let i = 0; i < msg.texts.length; i += msg.batchSize) {
    const t = await pipe(msg.texts.slice(i, i + msg.batchSize), { pooling, normalize: true });
    out.push(...t.tolist());
  }
  parentPort.postMessage({ type: 'done', count: out.length, peakRssMiB: peakRssMiB() });
});
