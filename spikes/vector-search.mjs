// Spike B: brute-force cosine top-10 over Float32Array vectors (384 dims, seeded random,
// normalised), at 10k / 100k / 500k vectors, on the main thread and with worker_threads.
// Vectors are unit length, so cosine similarity is a dot product.
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import { peakRssMiB, percentile, rng, round, writeResult } from './lib.mjs';
import { topK } from './search-core.mjs';

const DIMS = 384;
const K = 10;
const SIZES = (process.env.DOWSE_SPIKE_SIZES ?? '10000,25000,50000,75000,100000,500000')
  .split(',')
  .map(Number);
const QUERIES = Number(process.env.DOWSE_SPIKE_QUERIES ?? 200);
const WARMUP = 10;

function makeVectors(count, seed) {
  const rand = rng(seed);
  const buf = new SharedArrayBuffer(count * DIMS * 4);
  const data = new Float32Array(buf);
  for (let i = 0; i < count; i++) {
    let norm = 0;
    const o = i * DIMS;
    for (let d = 0; d < DIMS; d++) {
      const v = rand() * 2 - 1;
      data[o + d] = v;
      norm += v * v;
    }
    norm = Math.sqrt(norm);
    for (let d = 0; d < DIMS; d++) data[o + d] /= norm;
  }
  return { buf, data };
}

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  return {
    queries: s.length,
    p50Ms: round(percentile(s, 50), 3),
    p99Ms: round(percentile(s, 99), 3),
    maxMs: round(s[s.length - 1], 3),
  };
}

async function startWorkers(buf, count, n) {
  const workers = [];
  const per = Math.ceil(count / n);
  for (let i = 0; i < n; i++) {
    const start = i * per;
    const end = Math.min(count, start + per);
    const w = new Worker(new URL('./search-worker.mjs', import.meta.url), {
      workerData: { buf, dims: DIMS, start, end, k: K },
    });
    workers.push(w);
    await new Promise((resolve, reject) => {
      w.once('error', reject);
      w.once('message', resolve);
    });
  }
  return workers;
}

function workerQuery(workers, query) {
  return Promise.all(
    workers.map(
      (w) =>
        new Promise((resolve) => {
          w.once('message', (m) => resolve(m.top));
          w.postMessage({ query });
        }),
    ),
  ).then((parts) =>
    parts
      .flat()
      .sort((a, b) => b.score - a.score)
      .slice(0, K),
  );
}

const results = [];
for (const count of SIZES) {
  console.log(`== ${count} vectors`);
  const t0 = performance.now();
  const { buf, data } = makeVectors(count, 42);
  const buildMs = performance.now() - t0;
  const queries = Array.from({ length: QUERIES + WARMUP }, (_, i) => makeVectors(1, 1000 + i).data);

  for (let i = 0; i < WARMUP; i++) topK(data, DIMS, 0, count, queries[i], K);
  const single = [];
  let reference;
  for (let i = 0; i < QUERIES; i++) {
    const q = queries[WARMUP + i];
    const t = performance.now();
    const top = topK(data, DIMS, 0, count, q, K);
    single.push(performance.now() - t);
    if (i === 0) reference = top;
  }
  const rssSingle = peakRssMiB();

  const nWorkers = Math.min(4, os.cpus().length);
  const workers = await startWorkers(buf, count, nWorkers);
  for (let i = 0; i < WARMUP; i++) await workerQuery(workers, queries[i]);
  const multi = [];
  let agree = true;
  for (let i = 0; i < QUERIES; i++) {
    const q = queries[WARMUP + i];
    const t = performance.now();
    const top = await workerQuery(workers, q);
    multi.push(performance.now() - t);
    if (i === 0) agree = top.every((r, j) => r.index === reference[j].index);
  }
  await Promise.all(workers.map((w) => w.terminate()));

  results.push({
    vectors: count,
    dims: DIMS,
    k: K,
    vectorBytes: count * DIMS * 4,
    vectorMiB: round((count * DIMS * 4) / 1048576, 1),
    generateMs: round(buildMs, 0),
    mainThread: stats(single),
    workers: { count: nWorkers, ...stats(multi), sameTopKAsMainThread: agree },
    peakRssMiBAfterMainThreadRun: rssSingle,
    peakRssMiBAfterWorkerRun: peakRssMiB(),
  });
}

const comfortable = results.filter((r) => r.mainThread.p50Ms <= 50);
writeResult('vector-search', {
  method:
    'Seeded random unit vectors, dot-product scan keeping a size-10 list of the best scores, ' +
    'single main-thread scan vs vectors split across worker_threads (shared memory).',
  comfortableThresholdP50Ms: 50,
  largestTestedSizeWithMainThreadP50Within50Ms: comfortable.at(-1)?.vectors ?? null,
  results,
});
