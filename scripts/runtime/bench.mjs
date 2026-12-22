// One measurement phase in its own process, so the peak memory belongs to that phase alone.
//
//   node bench.mjs --option <name> --model <key> --phase single|pool --home <DOWSE_HOME>
//                  --chunks <chunks.jsonl> --out <result.json>
//
// single: one thread, one session. Reports model load time, chunks per second, peak RSS, and
//         writes the vectors (<out>.vec, float32) and the token ids (<out>.ids.json).
// pool:   the worker pool dowse uses (min(4, cpus - 1) threads, one single-thread session each).
//         Reports the time until every worker is ready, chunks per second (median of 3 passes after
//         a warm-up) and peak RSS, and writes the vectors of the last pass.
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { BATCH_SIZE, loadEmbedder } from './embedder.mjs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce(
      (acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc),
      [],
    ),
);
const { option, model, phase, home, chunks: chunksFile, out } = args;
if (!option || !model || !phase || !home || !chunksFile || !out) {
  console.error('missing arguments, see the top of bench.mjs');
  process.exit(2);
}
const MODELS = {
  minilm: { pooling: 'mean' },
  'bge-small': { pooling: 'cls' },
};
const spec = {
  option,
  folder: path.join(home, 'models', model, 'q8'),
  pooling: MODELS[model].pooling,
  maxTokens: 256,
  dimension: 384,
};
const texts = readFileSync(chunksFile, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const peakRssMiB = () => Number((process.resourceUsage().maxRSS / 1024).toFixed(0));

function writeVectors(vectors) {
  const all = new Float32Array(vectors.length * spec.dimension);
  vectors.forEach((v, i) => all.set(v, i * spec.dimension));
  writeFileSync(`${out}.vec`, Buffer.from(all.buffer));
}

const result = {
  option,
  model,
  phase,
  node: process.version,
  platform: `${os.platform()} ${os.arch()}`,
  cpu: os.cpus()[0]?.model,
  logicalCores: os.cpus().length,
  chunks: texts.length,
};

if (phase === 'single') {
  const t0 = performance.now();
  const embedder = await loadEmbedder({ ...spec, threads: 1 });
  result.loadMs = Math.round(performance.now() - t0);
  await embedder.embed(texts.slice(0, BATCH_SIZE)); // warm-up, not timed
  const t1 = performance.now();
  const vectors = await embedder.embed(texts);
  const seconds = (performance.now() - t1) / 1000;
  result.chunksPerSecond = Number((texts.length / seconds).toFixed(1));
  result.seconds = Number(seconds.toFixed(1));
  writeVectors(vectors);
  writeFileSync(`${out}.ids.json`, JSON.stringify(embedder.tokenIds(texts)));
  await embedder.close();
} else if (phase === 'pool') {
  const size = Math.max(1, Math.min(4, os.availableParallelism() - 1));
  result.workers = size;
  const t0 = performance.now();
  const workers = await Promise.all(
    Array.from({ length: size }, () => {
      const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
        workerData: { ...spec },
      });
      return new Promise((resolve, reject) => {
        worker.once('message', (m) =>
          m.type === 'ready' ? resolve(worker) : reject(new Error(m.message)),
        );
        worker.once('error', reject);
      });
    }),
  );
  result.readyMs = Math.round(performance.now() - t0);

  const embedAll = (all) =>
    new Promise((resolve, reject) => {
      const batches = [];
      for (let i = 0; i < all.length; i += BATCH_SIZE) batches.push(all.slice(i, i + BATCH_SIZE));
      const done = new Array(batches.length);
      let next = 0;
      let finished = 0;
      const give = (worker) => {
        if (next >= batches.length) return;
        const id = next++;
        worker.postMessage({ id, texts: batches[id] });
      };
      for (const worker of workers) {
        worker.removeAllListeners('message');
        worker.on('message', (m) => {
          if (m.type !== 'done') return reject(new Error(m.message));
          done[m.id] = m.vectors;
          if (++finished === batches.length) resolve(done.flat());
          else give(worker);
        });
        give(worker);
      }
    });

  await embedAll(texts.slice(0, size * BATCH_SIZE)); // warm-up, not timed
  const rates = [];
  let vectors = [];
  for (let pass = 0; pass < 3; pass++) {
    const t1 = performance.now();
    vectors = await embedAll(texts);
    rates.push(texts.length / ((performance.now() - t1) / 1000));
  }
  result.passesChunksPerSecond = rates.map((r) => Number(r.toFixed(1)));
  result.chunksPerSecond = Number(median(rates).toFixed(1));
  writeVectors(vectors);
  await Promise.all(workers.map((w) => w.terminate()));
} else {
  throw new Error(`unknown phase '${phase}'`);
}
result.peakRssMiB = peakRssMiB();
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.error(
  `${option} ${model} ${phase}: ${result.chunksPerSecond} chunks/s, peak ${result.peakRssMiB} MiB`,
);
process.exit(0);
