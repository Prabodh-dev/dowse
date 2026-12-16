// Shared helpers for the Phase 0 spike scripts.
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const spikesDir = import.meta.dirname;
// Committed results live in spikes/results. A run can write somewhere else (for example a fresh
// per-run folder in CI) by setting DOWSE_SPIKE_RESULTS, so it only ever uploads its own files.
export const resultsDir = process.env.DOWSE_SPIKE_RESULTS
  ? resolve(process.env.DOWSE_SPIKE_RESULTS)
  : join(spikesDir, 'results');
export const cacheDir = process.env.DOWSE_SPIKE_CACHE ?? join(spikesDir, '.cache');

export function envInfo() {
  const cpus = os.cpus();
  return {
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    node: process.version,
    cpuModel: cpus[0]?.model ?? 'unknown',
    logicalCores: cpus.length,
    totalMemMiB: Math.round(os.totalmem() / 1048576),
    ci: process.env.GITHUB_ACTIONS === 'true',
  };
}

export function writeResult(name, data, suffix = '') {
  mkdirSync(resultsDir, { recursive: true });
  const file = join(resultsDir, `${process.platform}-${name}${suffix}.json`);
  const body = {
    spike: name,
    generatedAt: new Date().toISOString(),
    // Present only in results written after the macOS peak-memory unit fix.
    peakRssUnitFixed: true,
    env: envInfo(),
    ...data,
  };
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  console.log(`wrote ${resolve(file)}`);
}

export function ensureDir(dir) {
  mkdirSync(dirname(join(dir, 'x')), { recursive: true });
  return dir;
}

export function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return NaN;
  const idx = Math.min(sortedAsc.length - 1, Math.ceil((p / 100) * sortedAsc.length) - 1);
  return sortedAsc[Math.max(0, idx)];
}

export function round(n, digits = 2) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

// Small seeded PRNG (mulberry32) so every run uses the same data.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function peakRssMiB() {
  // process.resourceUsage().maxRSS is in KiB on every platform Node supports. An earlier version
  // of this function assumed bytes on macOS, which made macOS values 1024 times too small.
  return round(process.resourceUsage().maxRSS / 1024, 1);
}
