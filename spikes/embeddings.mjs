// Spike A orchestrator: embedding models on CPU.
// Runs embed-case.mjs in a fresh process for every model, dtype and mode, then writes
// results/<platform>-embeddings.json. Needs network access once, to download the models.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cacheDir, round, writeResult } from './lib.mjs';

const MODELS = ['Xenova/all-MiniLM-L6-v2', 'Xenova/bge-small-en-v1.5'];
const DTYPES = ['fp32', 'q8'];

function runCase(mode, modelId, dtype) {
  const res = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'embed-case.mjs'), mode, modelId, dtype],
    {
      encoding: 'utf8',
      env: { ...process.env, NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY ?? '1' },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const line = res.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (res.status !== 0 || !line) {
    return {
      error: `${mode} failed (exit ${res.status})`,
      stderrTail: res.stderr.split('\n').slice(-8).join('\n'),
    };
  }
  return JSON.parse(line.slice('RESULT '.length));
}

function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

const cases = [];
for (const modelId of MODELS) {
  for (const dtype of DTYPES) {
    console.log(`== ${modelId} ${dtype}`);
    rmSync(join(cacheDir, 'models', modelId.replace('/', '__'), dtype), {
      recursive: true,
      force: true,
    });
    const download = runCase('download', modelId, dtype);
    if (download.error) {
      cases.push({
        modelId,
        dtype,
        download,
        status: 'download failed; model-dependent numbers not measured',
      });
      continue;
    }
    const bench = runCase('bench', modelId, dtype);
    const workers = runCase('workers', modelId, dtype);
    cases.push({ modelId, dtype, download, bench, workers });
  }
}

// How far do q8 vectors drift from fp32 vectors for the same text?
const quantDrift = [];
for (const modelId of MODELS) {
  try {
    const read = (d) =>
      JSON.parse(
        readFileSync(join(cacheDir, 'vectors', `${modelId.replace('/', '__')}-${d}.json`), 'utf8'),
      );
    const a = read('fp32');
    const b = read('q8');
    const sims = a.map((v, i) => cosine(v, b[i]));
    quantDrift.push({
      modelId,
      vectors: sims.length,
      meanCosineFp32VsQ8: round(sims.reduce((x, y) => x + y, 0) / sims.length, 4),
      minCosineFp32VsQ8: round(Math.min(...sims), 4),
    });
  } catch (e) {
    quantDrift.push({ modelId, error: String(e.message) });
  }
}

writeResult('embeddings', {
  library: '@huggingface/transformers',
  notes: [
    'coldLoadMs is the first load in a fresh process with files on local disk and the network disabled; the OS page cache is not dropped.',
    'warmLoadMs is a second load of the same model in the same process.',
    'Throughput uses synthetic ~200-word chunks truncated at 256 tokens, batch size 8.',
    'Peak memory is the process maxRSS of that case. For the worker case it is the main thread process, which includes all worker threads.',
  ],
  cases,
  quantDrift,
});
