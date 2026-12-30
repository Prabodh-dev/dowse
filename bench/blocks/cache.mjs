// The vector cache, measured the way docs/decisions/0008-vector-cache.md says: on one index, the
// same fresh-process searches with the cache on and off, interleaved (on, off, on, off, ...) so
// that drift of the machine reaches both equally.
import { statSync } from 'node:fs';
import path from 'node:path';
import { timedCli } from '../lib/run.mjs';
import { round, summarize } from '../lib/stats.mjs';
import { queriesFor, searchMemory, timePhases } from './search.mjs';

const rounded = (summary) => ({
  ...summary,
  median: round(summary.median),
  p95: round(summary.p95),
  min: round(summary.min),
  max: round(summary.max),
  iqr: round(summary.iqr),
});

/** 1 minus the median with the cache over the median without it. */
export function improvement(medianOn, medianOff) {
  return Number((1 - medianOn / medianOff).toFixed(4));
}

/**
 * Fresh-process search times with the cache on and off, `warmups` runs per arm thrown away and
 * then `pairs` pairs, each pair on the same query. Every run is checked to have succeeded.
 */
export function interleavedSearches({ home, mode, queries, warmups = 3, pairs = 60 }) {
  const list = queriesFor(queries, mode);
  const arms = { on: { DOWSE_VECTOR_CACHE: 'on' }, off: { DOWSE_VECTOR_CACHE: 'off' } };
  const once = (arm, query) => {
    const res = timedCli(['search', '--mode', mode, query], { home, env: arms[arm] });
    if (res.status !== 0) throw new Error(`search failed: ${res.stderr}`);
    return res.ms;
  };
  for (let i = 0; i < warmups; i++) {
    once('on', list[i % list.length]);
    once('off', list[i % list.length]);
  }
  const times = { on: [], off: [] };
  for (let i = 0; i < pairs; i++) {
    const query = list[(warmups + i) % list.length];
    times.on.push(round(once('on', query), 1));
    times.off.push(round(once('off', query), 1));
  }
  return times;
}

/** The whole block for one index: semantic and hybrid, phases, memory and the size of the file. */
export function cacheBlock({ home, chunks, queries, warmups = 3, pairs = 60, modes }) {
  const result = {
    chunks,
    warmups,
    pairs,
    cacheBytes: statSync(path.join(home, 'vectors.cache')).size,
    modes: {},
  };
  for (const mode of modes ?? ['semantic', 'hybrid']) {
    const times = interleavedSearches({ home, mode, queries, warmups, pairs });
    const on = { wallMs: times.on, ...rounded(summarize(times.on)) };
    const off = { wallMs: times.off, ...rounded(summarize(times.off)) };
    on.phases = timePhases({ home, mode, queries, env: { DOWSE_VECTOR_CACHE: 'on' } });
    off.phases = timePhases({ home, mode, queries, env: { DOWSE_VECTOR_CACHE: 'off' } });
    result.modes[mode] = { on, off, improvement: improvement(on.median, off.median) };
  }
  result.peakRssMiB = {
    on: searchMemory({ home, mode: 'semantic', queries, env: { DOWSE_VECTOR_CACHE: 'on' } })
      .peakRssMiB,
    off: searchMemory({ home, mode: 'semantic', queries, env: { DOWSE_VECTOR_CACHE: 'off' } })
      .peakRssMiB,
  };
  return result;
}
