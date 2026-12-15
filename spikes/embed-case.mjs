// One embedding measurement for a single model and dtype, run in its own process so peak
// memory (maxRSS) belongs to that case alone.
//   node embed-case.mjs download <modelId> <dtype>   (needs network, fills the cache)
//   node embed-case.mjs bench    <modelId> <dtype>   (network disabled, single thread)
//   node embed-case.mjs workers  <modelId> <dtype>   (network disabled, worker_threads)
import { readdirSync, statSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import { env, pipeline } from '@huggingface/transformers';
import { cacheDir, peakRssMiB, round } from './lib.mjs';
import { makeChunks } from './make-corpus.mjs';

const [mode, modelId, dtype] = process.argv.slice(2);
if (!mode || !modelId || !dtype) throw new Error('usage: embed-case.mjs <mode> <modelId> <dtype>');

const POOLING = modelId.includes('bge') ? 'cls' : 'mean';
const QUERY_PREFIX = modelId.includes('bge')
  ? 'Represent this sentence for searching relevant passages: '
  : '';
const MAX_LENGTH = 256;
const BATCH = 8;
const WARMUP_CHUNKS = 8;
const TIMED_CHUNKS = Number(process.env.DOWSE_SPIKE_CHUNKS ?? 96);

const modelCache = join(cacheDir, 'models', modelId.replace('/', '__'), dtype);
mkdirSync(modelCache, { recursive: true });
env.cacheDir = modelCache;
env.allowRemoteModels = mode === 'download';

function dirSize(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    total += e.isDirectory() ? dirSize(p) : statSync(p).size;
  }
  return total;
}

const sessionOptions = mode === 'workers' ? {} : { intraOpNumThreads: 1, interOpNumThreads: 1 };

async function load() {
  const t0 = performance.now();
  const pipe = await pipeline('feature-extraction', modelId, {
    dtype,
    device: 'cpu',
    session_options: sessionOptions,
  });
  pipe.tokenizer._tokenizerConfig.model_max_length = MAX_LENGTH;
  return { pipe, ms: performance.now() - t0 };
}

async function embed(pipe, texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const t = await pipe(texts.slice(i, i + BATCH), { pooling: POOLING, normalize: true });
    out.push(...t.tolist());
  }
  return out;
}

const result = { mode, modelId, dtype, pooling: POOLING, maxTokens: MAX_LENGTH, batchSize: BATCH };

if (mode === 'download') {
  const t0 = performance.now();
  const { pipe } = await load();
  await embed(pipe, ['first run']);
  result.downloadAndFirstLoadMs = round(performance.now() - t0, 0);
  result.diskBytes = dirSize(modelCache);
  result.diskMiB = round(result.diskBytes / 1048576, 1);
}

if (mode === 'bench') {
  // Cold load: first load in this fresh process, files already on local disk, network disabled.
  // The OS page cache cannot be dropped from here, so this is "cold process", not "cold disk".
  const cold = await load();
  result.offlineLoadWorks = true;
  result.coldLoadMs = round(cold.ms, 0);
  // Warm load: a second load of the same model in the same process.
  const warm = await load();
  result.warmLoadMs = round(warm.ms, 0);
  const pipe = cold.pipe;

  const chunks = makeChunks(WARMUP_CHUNKS + TIMED_CHUNKS);
  const lens = chunks.map((c) => pipe.tokenizer(c, { truncation: false }).input_ids.size);
  result.corpus = {
    timedChunks: TIMED_CHUNKS,
    tokenStatsOverChunks: lens.length,
    wordsPerChunk: 200,
    meanTokens: round(lens.reduce((a, b) => a + b, 0) / lens.length, 1),
    truncatedAtMaxTokens: lens.filter((n) => n > MAX_LENGTH).length,
  };
  await embed(pipe, chunks.slice(0, WARMUP_CHUNKS));
  const t0 = performance.now();
  const vecs = await embed(pipe, chunks.slice(WARMUP_CHUNKS));
  const sec = (performance.now() - t0) / 1000;
  result.singleThread = { seconds: round(sec, 2), chunksPerSecond: round(vecs.length / sec, 2) };

  // Tiny retrieval sanity check (12 docs, 12 queries).
  const q = JSON.parse(readFileSync(new URL('./data/quality.json', import.meta.url), 'utf8'));
  const docVecs = await embed(pipe, q.docs);
  const qVecs = await embed(
    pipe,
    q.queries.map((x) => QUERY_PREFIX + x),
  );
  let hits = 0;
  qVecs.forEach((qv, i) => {
    let best = -1;
    let bestScore = -Infinity;
    docVecs.forEach((dv, j) => {
      let s = 0;
      for (let k = 0; k < qv.length; k++) s += qv[k] * dv[k];
      if (s > bestScore) {
        bestScore = s;
        best = j;
      }
    });
    if (best === i) hits++;
  });
  result.tinyQualityCheck = { queries: qVecs.length, top1Correct: hits, dims: qVecs[0].length };

  // Save the first 32 vectors so fp32 and q8 can be compared afterwards.
  const outDir = join(cacheDir, 'vectors');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, `${modelId.replace('/', '__')}-${dtype}.json`),
    JSON.stringify(vecs.slice(0, 32)),
  );
}

if (mode === 'workers') {
  const nWorkers = Math.min(4, os.cpus().length);
  const chunks = makeChunks(TIMED_CHUNKS);
  const workers = [];
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: nWorkers }, () => {
      const w = new Worker(new URL('./embed-worker.mjs', import.meta.url), {
        workerData: {
          modelId,
          dtype,
          cacheDir: modelCache,
          pooling: POOLING,
          maxLength: MAX_LENGTH,
        },
      });
      workers.push(w);
      return new Promise((resolve, reject) => {
        w.once('error', reject);
        w.on('message', (m) => m.type === 'ready' && resolve());
      });
    }),
  );
  result.allWorkersReadyMs = round(performance.now() - t0, 0);
  const shardSize = Math.ceil(chunks.length / nWorkers);
  const peaks = [];
  const t1 = performance.now();
  await Promise.all(
    workers.map(
      (w, i) =>
        new Promise((resolve, reject) => {
          w.once('error', reject);
          w.on('message', (m) => {
            if (m.type === 'done') {
              peaks.push(m.peakRssMiB);
              resolve();
            }
          });
          w.postMessage({
            type: 'run',
            texts: chunks.slice(i * shardSize, (i + 1) * shardSize),
            batchSize: BATCH,
          });
        }),
    ),
  );
  const sec = (performance.now() - t1) / 1000;
  result.workers = {
    count: nWorkers,
    chunks: chunks.length,
    seconds: round(sec, 2),
    chunksPerSecond: round(chunks.length / sec, 2),
    note: 'each worker runs one single-threaded ONNX session; load time excluded',
  };
  await Promise.all(workers.map((w) => w.terminate()));
}

result.processPeakRssMiB = peakRssMiB();
console.log(`RESULT ${JSON.stringify(result)}`);
