// The real data everything else is derived from: the Django and Flask documentation indexed
// with the real model. Indexing it is also the measurement of index speed.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../lib/machine.mjs';
import { cli, timedCli } from '../lib/run.mjs';
import { round } from '../lib/stats.mjs';

const dist = (file) => pathToFileURL(path.join(repoRoot, 'dist', file)).href;

/** Downloads the pinned corpus (network). Skipped when the folder is already there. */
export function ensureCorpus(corpus) {
  if (existsSync(path.join(corpus, 'django')) && existsSync(path.join(corpus, 'flask'))) return;
  const res = spawnSync(
    process.execPath,
    [path.join(repoRoot, 'eval', 'fetch-corpus.mjs'), corpus],
    {
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  if (res.status !== 0) throw new Error('could not fetch the corpus');
}

/** Puts the minilm model into <home>/models: copied from `modelFrom`, or downloaded. */
export function ensureModel({ home, modelFrom }) {
  mkdirSync(home, { recursive: true });
  if (existsSync(path.join(home, 'models', 'minilm'))) return;
  if (modelFrom)
    cpSync(path.join(modelFrom, 'models'), path.join(home, 'models'), { recursive: true });
  else cli(['model', 'download', '--model', 'minilm', '--yes'], { home });
}

/** Worker counts to measure: 1, 2 and 4, but never more than the machine has cores. */
export function workerCounts(cores = cpus().length) {
  return [1, 2, 4].filter((n) => n <= Math.max(1, cores));
}

/**
 * Indexes the corpus into a fresh data folder with each worker count. Returns one result per
 * count, and leaves the last data folder in place for exportBase.
 */
export function indexSpeed({ work, modelHome, corpus, workers }) {
  const results = [];
  let lastHome = null;
  for (const count of workers) {
    const home = path.join(work, `index-speed-${count}`);
    rmSync(home, { recursive: true, force: true });
    ensureModel({ home, modelFrom: modelHome });
    const run = timedCli(['index', corpus], { home, env: { DOWSE_WORKERS: String(count) } });
    if (run.status !== 0) throw new Error(`index failed: ${run.stderr}`);
    const text = run.stdout;
    const chunks = Number(/Index now holds \d+ files in (\d+) chunks/.exec(text)?.[1]);
    const files = Number(/Index now holds (\d+) files/.exec(text)?.[1]);
    const embedded = /embedded (\d+) chunks in ([\d.]+) s/.exec(text);
    results.push({
      workers: count,
      files,
      chunks,
      totalMs: round(run.ms),
      chunksPerSecondTotal: round((chunks / run.ms) * 1000),
      embedMs: embedded ? round(Number(embedded[2]) * 1000) : null,
      chunksPerSecondEmbedding: embedded ? round(Number(embedded[1]) / Number(embedded[2])) : null,
    });
    if (lastHome) rmSync(lastHome, { recursive: true, force: true });
    lastHome = home;
  }
  return { results, lastHome };
}

/** Writes the real chunk texts and their real vectors of an index to <baseDir>. */
export async function exportBase({ home, baseDir }) {
  const { openStore } = await import(dist('store/index.js'));
  const store = await openStore(path.join(home, 'dowse.db'));
  try {
    const model = store.getIndexModel();
    const block = store.loadVectors(model);
    const texts = [];
    for (let i = 0; i < block.ids.length; i += 1000) {
      for (const hit of store.chunkHits(block.ids.slice(i, i + 1000))) texts.push(hit.text);
    }
    if (texts.length !== block.ids.length) throw new Error('some real chunks have no text');
    mkdirSync(baseDir, { recursive: true });
    writeFileSync(path.join(baseDir, 'base-texts.json'), JSON.stringify(texts));
    writeFileSync(path.join(baseDir, 'base-vectors.f32'), new Uint8Array(block.data.buffer));
    return { chunks: texts.length, dim: model.dim, model: model.modelId };
  } finally {
    store.close();
  }
}
