import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { repoRoot } from './machine.mjs';

export const cliPath = path.join(repoRoot, 'dist', 'cli.js');
export const hookPath = path.join(repoRoot, 'bench', 'rss-hook.mjs');

/** The environment of a dowse process: its own data folder, and no stray settings. */
export function envFor(home, extra = {}) {
  // The vector cache is off unless a measurement asks for it, so that the tables of search time
  // by size keep meaning "read from SQLite"; the cache has its own interleaved block.
  const env = {
    ...process.env,
    DOWSE_HOME: home,
    DOWSE_VECTOR_CACHE: 'off',
    NO_COLOR: '1',
    ...extra,
  };
  delete env.DOWSE_DEBUG;
  return env;
}

/**
 * Runs the built command line in a fresh process and times it from spawn to exit. `bin` and
 * `nodeArgs` let a caller run an installed copy or add `--import`.
 */
export function timedCli(args, { home, env = {}, bin = cliPath, nodeArgs = [], input } = {}) {
  const start = performance.now();
  const res = spawnSync(process.execPath, [...nodeArgs, bin, ...args], {
    env: envFor(home, env),
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ms: performance.now() - start,
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/** Like timedCli, but fails loudly: a benchmark of a broken command means nothing. */
export function cli(args, options) {
  const res = timedCli(args, options);
  if (res.status !== 0) {
    throw new Error(`dowse ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return res;
}

/** Peak resident memory in MiB of one run of the command line (see rss-hook.mjs). */
export function peakRssMiB(args, { home, env = {}, bin = cliPath } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dowse-rss-'));
  const file = path.join(dir, 'rss.txt');
  try {
    cli(args, {
      home,
      env: { ...env, DOWSE_BENCH_RSS: file },
      bin,
      nodeArgs: ['--import', hookUrl()],
    });
    return Number(readFileSync(file, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function hookUrl() {
  return new URL(`file://${hookPath.startsWith('/') ? '' : '/'}${hookPath.replaceAll('\\', '/')}`)
    .href;
}
