// Everything that is measured on one index of a given size: fresh-process search time per mode,
// the phases of a search, the warm case, memory and disk.
import { spawnSync } from 'node:child_process';
import { statSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { repoRoot } from '../lib/machine.mjs';
import { envFor, peakRssMiB, timedCli } from '../lib/run.mjs';
import { median, round, summarize } from '../lib/stats.mjs';

const require = createRequire(import.meta.url);

const rounded = (summary) => ({
  ...summary,
  median: round(summary.median),
  p95: round(summary.p95),
  min: round(summary.min),
  max: round(summary.max),
  iqr: round(summary.iqr),
});

/** The queries of a mode: words for keyword search, questions for the other two. */
export const queriesFor = (queries, mode) =>
  mode === 'keyword' ? queries.keyword : queries.questions;

/**
 * Fresh-process search time: `warmups` runs that are thrown away, then `runs` timed ones,
 * rotating through the queries. `repeats` independent blocks are kept side by side.
 */
export function timeSearches({ home, mode, queries, warmups = 3, runs = 30, repeats = 1 }) {
  const list = queriesFor(queries, mode);
  const blocks = [];
  for (let r = 0; r < repeats; r++) {
    for (let i = 0; i < warmups; i++) {
      const res = timedCli(['search', '--mode', mode, list[i % list.length]], { home });
      if (res.status !== 0) throw new Error(`search failed: ${res.stderr}`);
    }
    const wallMs = [];
    for (let i = 0; i < runs; i++) {
      const res = timedCli(['search', '--mode', mode, list[(warmups + i) % list.length]], { home });
      if (res.status !== 0) throw new Error(`search failed: ${res.stderr}`);
      wallMs.push(round(res.ms, 1));
    }
    blocks.push({ wallMs, ...rounded(summarize(wallMs)) });
  }
  return blocks;
}

/** The steps of one search (bench/phases.mjs), median of `runs` fresh processes. */
export function timePhases({ home, mode, queries, runs = 5, env = {} }) {
  const list = queriesFor(queries, mode);
  const all = [];
  for (let i = 0; i < runs + 1; i++) {
    const res = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'bench', 'phases.mjs'), mode, list[i % list.length]],
      { env: envFor(home, env), encoding: 'utf8' },
    );
    if (res.status !== 0) throw new Error(`phases failed: ${res.stderr}`);
    if (i > 0) all.push(JSON.parse(res.stdout.trim().split('\n').at(-1))); // the first run warms the cache
  }
  const keys = Object.keys(all[0]).filter((k) => k !== 'outputBytes');
  return Object.fromEntries(keys.map((k) => [k, round(median(all.map((p) => p[k])))]));
}

/** The same queries in one process that keeps the store, the model and the vectors loaded. */
export function timeWarm({ home, mode, queriesFile, runs = 60 }) {
  const res = spawnSync(
    process.execPath,
    [path.join(repoRoot, 'bench', 'warm.mjs'), mode, queriesFile, String(runs)],
    { env: envFor(home), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (res.status !== 0) throw new Error(`warm run failed: ${res.stderr}`);
  const out = JSON.parse(res.stdout.trim().split('\n').at(-1));
  return { openMs: round(out.openMs), ...rounded(summarize(out.times.slice(3))) };
}

/** Peak resident memory of a fresh search, the highest of `runs` runs. */
export function searchMemory({ home, mode, queries, runs = 3, env = {} }) {
  const list = queriesFor(queries, mode);
  const values = [];
  for (let i = 0; i < runs; i++) {
    values.push(peakRssMiB(['search', '--mode', mode, list[i % list.length]], { home, env }));
  }
  return { peakRssMiB: round(Math.max(...values)), runs };
}

/** Size of the database file (and its write-ahead log) and how much of it the vectors take. */
export function diskUse({ home, chunks }) {
  const file = path.join(home, 'dowse.db');
  const bytes = [file, `${file}-wal`].reduce(
    (s, f) => s + (existsSync(f) ? statSync(f).size : 0),
    0,
  );
  const Database = require('better-sqlite3');
  const db = new Database(file, { readonly: true });
  try {
    const rows = db.prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name').all();
    const vectors = rows
      .filter((r) => r.name === 'vectors' || r.name.startsWith('sqlite_autoindex_vectors'))
      .reduce((s, r) => s + r.bytes, 0);
    const payload = db.prepare('SELECT SUM(length(vector)) AS n FROM vectors').get().n;
    return {
      dbBytes: bytes,
      bytesPerChunk: round(bytes / chunks),
      vectorTableBytes: vectors,
      withoutVectorsBytesPerChunk: round((bytes - vectors) / chunks),
      vectorPayloadBytesPerChunk: round(payload / chunks),
    };
  } finally {
    db.close();
  }
}
