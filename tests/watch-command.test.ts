import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeProvider } from '../src/embed/fake.js';
import type { EmbedderProvider, OpenOptions } from '../src/embed/types.js';
import { lockPath } from '../src/watch/lock.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';
import { FakeSource, eventually, startWatch, type RunningWatch } from './watch-helpers.js';

let home: string;
let tree: string;
const running: RunningWatch[] = [];

beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-tree-');
});
afterEach(async () => {
  for (const w of running.splice(0)) await w.stop();
  cleanupTempDirs();
});

function watch(args: string[], extra: Partial<Parameters<typeof startWatch>[1]> = {}) {
  const w = startWatch(args, { home, embedders: fakeProvider(), ...extra });
  running.push(w);
  return w;
}
const run = (args: string[], embedders: EmbedderProvider = fakeProvider()) =>
  dowse(args, { home, embedders });

const keywordHits = async (word: string): Promise<string[]> =>
  (
    JSON.parse((await run(['search', '--mode', 'keyword', '--json', word])).stdout) as {
      path: string;
    }[]
  ).map((h) => h.path);

function integrity(): string {
  const db = new Database(path.join(home, 'dowse.db'), { readonly: true });
  try {
    return (db.pragma('integrity_check') as { integrity_check: string }[])[0]!.integrity_check;
  } finally {
    db.close();
  }
}

describe('dowse watch', () => {
  it('indexes the folders first, then follows hints, and stops with exit code 0', async () => {
    writeTree(tree, { 'a.txt': 'first words here' });
    const source = new FakeSource();
    const w = watch(['--debounce', '0', tree], { watchSource: source });
    await w.ready();
    expect(w.output()).toContain(`Indexing ${tree}`);
    expect(w.output()).toContain('added 1, updated 0, unchanged 0, removed 0');
    expect(w.output()).toContain(`Watching 1 folder (Ctrl+C stops):\n  ${tree}\n`);
    expect(await keywordHits('first')).toEqual(['a.txt']);

    writeTree(tree, { 'b.txt': 'second file arrives' });
    source.emit(tree, 'b.txt');
    await eventually(
      async () => (await keywordHits('arrives')).length === 1,
      15_000,
      'b.txt in the index',
    );
    expect(w.output()).toMatch(/Z {2}added 1, updated 0, removed 0, skipped 0/);

    const result = await w.stop();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Stopped.');
    expect(existsSync(lockPath(home))).toBe(false);
    expect(source.registrations.every((r) => r.closed)).toBe(true);
    expect(integrity()).toBe('ok');
  });

  it('without folders watches every indexed folder, after catching up', async () => {
    const other = tempDir('dowse-tree2-');
    writeTree(tree, { 'a.txt': 'alpha words' });
    writeTree(other, { 'b.txt': 'bravo words' });
    await run(['index', tree, other]);
    writeTree(tree, { 'while-away.txt': 'changed while nothing watched' });
    const source = new FakeSource();
    const w = watch(['--no-embed'], { watchSource: source });
    await w.ready();
    expect(w.output()).toContain('Watching 2 folders');
    expect(source.registrations.map((r) => r.folder).sort()).toEqual([tree, other].sort());
    expect(await keywordHits('nothing')).toEqual(['while-away.txt']);
    expect((await w.stop()).code).toBe(0);
  });

  it('says what to do when nothing is indexed', async () => {
    const res = await run(['watch']);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('nothing is indexed yet. Run: dowse watch <folder>');
    expect(existsSync(path.join(home, 'dowse.db'))).toBe(false);
  });

  it('rejects bad arguments with exit code 2', async () => {
    expect((await run(['watch', '--debounce', 'soon', tree])).code).toBe(2);
    expect((await run(['watch', '--rescan-every', '0', tree])).code).toBe(2);
    expect((await run(['watch', '--nope', tree])).code).toBe(2);
    expect((await run(['watch', path.join(tree, 'missing')])).code).toBe(1);
  });

  it('refuses to start a second watcher and names the first', async () => {
    writeTree(tree, { 'a.txt': 'alpha' });
    const first = watch(['--no-embed', tree], { watchSource: new FakeSource() });
    await first.ready();
    const second = await run(['watch', '--no-embed', tree]);
    expect(second.code).toBe(1);
    expect(second.stderr).toContain(`a watcher is already running (process ${process.pid}`);
    expect(second.stderr).toContain(`watching ${tree}`);
    expect(second.stderr).toContain(lockPath(home));
    expect(existsSync(lockPath(home))).toBe(true); // the first one's lock was not touched
    expect((await first.stop()).code).toBe(0);
    expect(existsSync(lockPath(home))).toBe(false);
  });

  it('makes dowse index and dowse forget refuse while it runs, and work again after', async () => {
    writeTree(tree, { 'a.txt': 'alpha words' });
    const w = watch(['--no-embed', tree], { watchSource: new FakeSource() });
    await w.ready();

    const index = await run(['index', tree]);
    expect(index.code).toBe(1);
    expect(index.stderr).toContain(`a watcher is running (process ${process.pid})`);
    expect(index.stderr).toContain('dowse index cannot run now');
    const forgetOne = await run(['forget', tree]);
    expect(forgetOne.code).toBe(1);
    expect(forgetOne.stderr).toContain('dowse forget cannot run now');
    const forgetAll = await run(['forget', '--all', '--yes']);
    expect(forgetAll.code).toBe(1);
    // Nothing was touched, and searching still works.
    expect(await keywordHits('alpha')).toEqual(['a.txt']);

    await w.stop();
    expect((await run(['index', tree])).code).toBe(0);
    expect((await run(['forget', tree])).code).toBe(0);
  });

  it('shows in dowse status whether a watcher runs, and which folders', async () => {
    writeTree(tree, { 'a.txt': 'alpha' });
    expect((await run(['status'])).stdout).toMatch(/Watcher:\s+not running/);
    const w = watch(['--no-embed', tree], { watchSource: new FakeSource() });
    await w.ready();
    const status = (await run(['status'])).stdout;
    expect(status).toMatch(
      new RegExp(`Watcher:\\s+running \\(process ${process.pid}, since \\d{4}-`),
    );
    expect(status).toContain(`Watched folders:\n  ${tree}\n`);
    await w.stop();
    expect((await run(['status'])).stdout).toMatch(/Watcher:\s+not running/);
  });

  it('ignores a lock left by a process that is gone', async () => {
    writeTree(tree, { 'a.txt': 'alpha' });
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
    const dead = Number(child.stdout.toString());
    writeFileSync(lockPath(home), JSON.stringify({ pid: dead, startedAt: 1, folders: [tree] }));
    expect((await run(['status'])).stdout).toMatch(/Watcher:\s+not running/);
    expect((await run(['index', tree])).code).toBe(0); // not blocked by the stale lock
    const w = watch(['--no-embed', tree], { watchSource: new FakeSource() });
    await w.ready();
    expect((await w.stop()).code).toBe(0);
  });

  it('stops at once when Ctrl+C came while it was still catching up', async () => {
    writeTree(tree, { 'a.txt': 'alpha' });
    const abort = new AbortController();
    abort.abort();
    const w = startWatch(['--no-embed', tree], {
      home,
      embedders: fakeProvider(),
      watchSource: new FakeSource(),
      signal: abort.signal,
    });
    expect(await w.finished).toBe(0);
    expect(existsSync(lockPath(home))).toBe(false);
  });

  it('stops when the stop file appears (the end-to-end test uses this on Windows)', async () => {
    writeTree(tree, { 'a.txt': 'alpha' });
    const stopFile = path.join(home, 'stop-now');
    const w = startWatch(['--no-embed', tree], {
      home,
      embedders: fakeProvider(),
      watchSource: new FakeSource(),
      env: { DOWSE_WATCH_STOP_FILE: stopFile },
      signal: new AbortController().signal, // never pressed
    });
    running.push(w);
    await w.ready();
    writeFileSync(stopFile, '');
    expect(await w.finished).toBe(0);
    expect(w.output()).toContain('Stopped.');
    expect(existsSync(lockPath(home))).toBe(false);
  });
});

describe('dowse watch and embeddings', () => {
  function recording(): EmbedderProvider & { workers: number[] } {
    const inner = fakeProvider();
    const workers: number[] = [];
    return {
      workers,
      isInstalled: (key) => inner.isInstalled(key),
      open: (key: string, options: OpenOptions) => {
        workers.push(options.workers);
        return inner.open(key, options);
      },
    };
  }

  it('embeds new chunks in the background with one worker', async () => {
    writeTree(tree, { 'a.txt': 'alpha words' });
    const provider = recording();
    const source = new FakeSource();
    const w = watch(['--debounce', '0', tree], { embedders: provider, watchSource: source });
    await w.ready();
    expect(w.output()).toContain('Embedding 1 chunks with minilm');
    writeTree(tree, { 'b.txt': 'second file to embed' });
    source.emit(tree, 'b.txt');
    await eventually(
      async () => /Embedded chunks:\s+2 of 2/.test((await run(['status'])).stdout),
      15_000,
      'the new chunk to be embedded',
    );
    expect(w.output()).toMatch(/embedded 1 chunks in/);
    expect(provider.workers.length).toBeGreaterThan(0);
    expect(new Set(provider.workers)).toEqual(new Set([1]));
    // The hybrid search finds it through the vectors as well.
    const hits = JSON.parse((await run(['search', '--json', 'embed'])).stdout) as {
      mode: string;
    }[];
    expect(hits[0]?.mode).toBe('hybrid');
    expect((await w.stop()).code).toBe(0);
  });

  it('uses the number of workers DOWSE_WORKERS asks for', async () => {
    writeTree(tree, { 'a.txt': 'alpha words' });
    const provider = recording();
    const w = watch([tree], {
      embedders: provider,
      watchSource: new FakeSource(),
      env: { DOWSE_WORKERS: '3' },
    });
    await w.ready();
    expect(new Set(provider.workers)).toEqual(new Set([3]));
    await w.stop();
  });

  it('does not touch the model with --no-embed, and says so when none is installed', async () => {
    writeTree(tree, { 'a.txt': 'alpha words' });
    const provider = recording();
    const off = watch(['--no-embed', tree], { embedders: provider, watchSource: new FakeSource() });
    await off.ready();
    expect(provider.workers).toEqual([]);
    await off.stop();

    const none = watch([tree], { embedders: fakeProvider([]), watchSource: new FakeSource() });
    await none.ready();
    expect(none.output()).toContain('No embedding model is installed');
    expect((await none.stop()).code).toBe(0);
  });
});
