import { appendFileSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { indexRoot } from '../src/indexer.js';
import { SqliteStore } from '../src/store/sqlite.js';
import { Watcher, type WatcherOptions } from '../src/watch/watcher.js';
import { cleanupTempDirs, tempDir, writeTree } from './helpers.js';
import { FakeClock, FakeSource } from './watch-helpers.js';

let root: string;
let home: string;
let store: SqliteStore;
let source: FakeSource;
let clock: FakeClock;
let log: string[];
let warnings: string[];
const watchers: Watcher[] = [];

const MAX = 100_000;

beforeEach(() => {
  root = tempDir('dowse-watch-root-');
  home = tempDir('dowse-watch-home-');
  store = new SqliteStore(path.join(home, 'dowse.db'));
  source = new FakeSource();
  clock = new FakeClock();
  log = [];
  warnings = [];
});
afterEach(async () => {
  for (const w of watchers.splice(0)) await w.stop();
  store.close();
  cleanupTempDirs();
});

async function start(
  extra: Partial<WatcherOptions> = {},
  roots: string[] = [root],
): Promise<Watcher> {
  for (const r of roots) await indexRoot(store, r, { maxFileSize: MAX });
  const watcher = new Watcher({
    store,
    roots,
    source,
    clock,
    index: { maxFileSize: MAX, excludeAbs: [home] },
    platform: process.platform,
    log: (line, kind) => (kind === 'warn' ? warnings : log).push(line),
    ...extra,
  });
  watchers.push(watcher);
  watcher.start();
  return watcher;
}

/** Sends hints, lets the debounce pass and waits for the batch to finish. */
async function hint(watcher: Watcher, ...names: (string | null)[]): Promise<void> {
  for (const name of names) source.emit(root, name);
  clock.advance(500);
  await watcher.idle();
}

const find = (word: string): string[] =>
  store
    .search(`"${word}"`, { limit: 50 })
    .map((h) => h.relPath)
    .sort();

const all = (): string[] =>
  store
    .listFiles(store.findRoot(root)!.id)
    .map((f) => f.relPath)
    .sort();

/** Makes the next write of a file look new to the size and time check. */
function touch(file: string, secondsAhead: number): void {
  const t = new Date(Date.now() + secondsAhead * 1000);
  utimesSync(file, t, t);
}

describe('batches and the debounce', () => {
  it('waits for quiet, then handles all hints in one batch, once per path', async () => {
    writeTree(root, { 'a.txt': 'first words' });
    const watcher = await start();
    writeTree(root, { 'b.txt': 'second file' });
    source.emit(root, 'b.txt');
    clock.advance(499);
    await watcher.idle();
    expect(watcher.batchCount).toBe(0); // 499 ms of quiet is not enough
    source.emit(root, 'b.txt'); // a repeat restarts the wait
    source.emit(root, 'b.txt');
    clock.advance(499);
    await watcher.idle();
    expect(watcher.batchCount).toBe(0);
    clock.advance(1);
    await watcher.idle();
    expect(watcher.batchCount).toBe(1);
    expect(find('second')).toEqual(['b.txt']);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ {2}added 1, updated 0, removed 0, skipped 0$/,
    );
  });

  it('never waits longer than the maximum while hints keep coming', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start({ debounceMs: 500, maxWaitMs: 2000 });
    writeTree(root, { 'log.txt': 'busy file' });
    for (let i = 0; i < 6; i++) {
      source.emit(root, 'log.txt');
      clock.advance(400); // never quiet for 500 ms
    }
    await watcher.idle();
    expect(watcher.batchCount).toBe(1);
    expect(find('busy')).toEqual(['log.txt']);
  });

  it('prints nothing for a batch that changed nothing, and paths with --verbose', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const quiet = await start();
    await hint(quiet, 'a.txt', 'missing.txt');
    expect(quiet.batchCount).toBe(1);
    expect(log).toEqual([]);
    await quiet.stop();

    const loud = new Watcher({
      store,
      roots: [root],
      source,
      clock,
      index: { maxFileSize: MAX, excludeAbs: [home] },
      platform: process.platform,
      verbose: true,
      log: (line) => log.push(line),
    });
    watchers.push(loud);
    loud.start();
    writeTree(root, { 'v.txt': 'verbose file' });
    await hint(loud, 'v.txt', 'ghost.txt');
    expect(log.join('\n')).toContain('added v.txt');
    expect(log[0]).toContain('(2 paths)');
  });
});

describe('what a file system looks like after the hints', () => {
  it('adds, edits, renames and deletes files', async () => {
    writeTree(root, { 'keep.txt': 'unchanged content' });
    const watcher = await start();

    writeTree(root, { 'doc.txt': 'harbour lamp oil' });
    await hint(watcher, 'doc.txt');
    expect(find('harbour')).toEqual(['doc.txt']);

    writeFileSync(path.join(root, 'doc.txt'), 'harbour beacon tower now');
    touch(path.join(root, 'doc.txt'), 5);
    await hint(watcher, 'doc.txt');
    expect(find('beacon')).toEqual(['doc.txt']);
    expect(find('lamp')).toEqual([]);

    renameSync(path.join(root, 'doc.txt'), path.join(root, 'renamed.txt'));
    await hint(watcher, 'doc.txt', 'renamed.txt');
    expect(find('beacon')).toEqual(['renamed.txt']);
    expect(all()).toEqual(['keep.txt', 'renamed.txt']);

    rmSync(path.join(root, 'renamed.txt'));
    await hint(watcher, 'renamed.txt');
    expect(find('beacon')).toEqual([]);
    expect(all()).toEqual(['keep.txt']);
  });

  it('decides by the file system, not by what the hints say', async () => {
    writeTree(root, { 'a.txt': 'alpha one' });
    const watcher = await start();
    // The hint names a file that is not there, and the real new file is never mentioned.
    writeTree(root, { 'unmentioned.txt': 'quiet newcomer' });
    await hint(watcher, 'a-different-name.txt');
    expect(find('newcomer')).toEqual([]);
    // Once it is mentioned it is found, whatever the hint "meant".
    await hint(watcher, 'unmentioned.txt');
    expect(find('newcomer')).toEqual(['unmentioned.txt']);
  });

  it('survives an editor that saves through a temporary file and a rename', async () => {
    writeTree(root, { 'essay.txt': 'draft zero version' });
    const watcher = await start();
    // Write essay.txt.tmp~, move it over essay.txt. The temporary name is gone by the time the
    // batch runs and the swap file never held text.
    writeTree(root, { 'essay.txt.tmp': 'final version of the essay' });
    writeFileSync(path.join(root, '.essay.txt.swp'), Buffer.from([0, 1, 2, 0, 0]));
    source.emit(root, 'essay.txt.tmp');
    source.emit(root, '.essay.txt.swp');
    renameSync(path.join(root, 'essay.txt.tmp'), path.join(root, 'essay.txt'));
    touch(path.join(root, 'essay.txt'), 5);
    rmSync(path.join(root, '.essay.txt.swp'));
    await hint(watcher, 'essay.txt', '.essay.txt.swp', 'essay.txt.tmp');
    expect(find('final')).toEqual(['essay.txt']);
    expect(find('zero')).toEqual([]);
    expect(all()).toEqual(['essay.txt']); // no temporary file in the index
  });

  it('removes a file that became binary, too large or a link', async () => {
    writeTree(root, { 'a.txt': 'plain words', 'b.txt': 'more plain words' });
    const watcher = await start({ index: { maxFileSize: 200, excludeAbs: [home] } });
    writeFileSync(path.join(root, 'a.txt'), Buffer.from([112, 0, 108, 0, 97, 0, 105, 0, 110]));
    touch(path.join(root, 'a.txt'), 5);
    writeFileSync(path.join(root, 'b.txt'), 'x '.repeat(300));
    touch(path.join(root, 'b.txt'), 5);
    await hint(watcher, 'a.txt', 'b.txt');
    expect(all()).toEqual([]);
    expect(log.join('\n')).toContain('removed 2');
    expect(log.join('\n')).toContain('skipped 2');
  });

  it('indexes the files of a new folder and removes those of a folder that went away', async () => {
    writeTree(root, { 'old/one.txt': 'old folder file', 'old/sub/two.txt': 'deeper old file' });
    const watcher = await start();
    renameSync(path.join(root, 'old'), path.join(root, 'new'));
    writeTree(root, { 'new/three.txt': 'added after the move' });
    await hint(watcher, 'old', 'new');
    expect(all()).toEqual(['new/one.txt', 'new/sub/two.txt', 'new/three.txt'].sort());
    expect(find('deeper')).toEqual(['new/sub/two.txt']);
  });

  it('does not read a file again whose content has not changed', async () => {
    writeTree(root, { 'a.txt': 'same words here' });
    const watcher = await start();
    const before = store.findFile(store.findRoot(root)!.id, 'a.txt')!;
    writeFileSync(path.join(root, 'a.txt'), 'same words here'); // same text, new time
    touch(path.join(root, 'a.txt'), 5);
    await hint(watcher, 'a.txt');
    const after = store.findFile(store.findRoot(root)!.id, 'a.txt')!;
    expect(after.id).toBe(before.id);
    expect(after.mtimeMs).not.toBe(before.mtimeMs); // touched, not rewritten
    expect(log).toEqual([]);
  });

  it('accepts hints with the other kind of slash, other case and another Unicode form', async () => {
    writeTree(root, { 'Docs/Cafe\u0301.txt': 'espresso notes' });
    const watcher = await start({ platform: 'win32' });
    appendFileSync(path.join(root, 'Docs', 'Cafe\u0301.txt'), ' and more');
    touch(path.join(root, 'Docs', 'Cafe\u0301.txt'), 5);
    await hint(watcher, 'DOCS\\Caf\u00e9.TXT');
    expect(find('more')).toEqual(['Docs/Cafe\u0301.txt']);
    expect(all()).toEqual(['Docs/Cafe\u0301.txt']);
  });

  it('ignores hints for places outside the folder and for dowse’s own data folder', async () => {
    const dataInside = path.join(root, '.dowse-data');
    mkdirSync(dataInside);
    writeFileSync(path.join(dataInside, 'dowse.db-wal'), 'x');
    const watcher = await start({ index: { maxFileSize: MAX, excludeAbs: [home, dataInside] } });
    source.emit(root, '../elsewhere.txt');
    source.emit(root, '.dowse-data/dowse.db-wal');
    clock.advance(1000);
    await watcher.idle();
    expect(clock.pending).toBe(0);
    expect(watcher.batchCount).toBe(0);
  });
});

describe('the same rules as the crawler', () => {
  it('never indexes a secret that appears while watching', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start();
    writeTree(root, {
      '.env': 'TOKEN=secretvalue',
      'keys/server.pem': 'secretvalue',
      'app/credentials.json': 'secretvalue',
      '.ssh/id_rsa': 'secretvalue',
      'deep/.aws/config': 'secretvalue',
      'notes.txt': 'plain notes file',
    });
    await hint(
      watcher,
      '.env',
      'keys',
      'keys/server.pem',
      'app/credentials.json',
      '.ssh',
      '.ssh/id_rsa',
      'deep',
      'deep/.aws/config',
      'notes.txt',
    );
    expect(find('secretvalue')).toEqual([]);
    expect(all()).toEqual(['a.txt', 'notes.txt']);
  });

  it('removes a secret that was indexed by mistake in an older version when it changes', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start();
    // Pretend an old index holds a file that the rules now forbid.
    store.writeFile({
      rootId: store.findRoot(root)!.id,
      relPath: '.env',
      absPath: path.join(root, '.env'),
      size: 5,
      mtimeMs: 1,
      hash: 'x',
      chunks: [{ ordinal: 0, text: 'oldsecret', startLine: 1, endLine: 1 }],
    });
    writeTree(root, { '.env': 'oldsecret' });
    await hint(watcher, '.env');
    expect(find('oldsecret')).toEqual([]);
  });

  it('follows .gitignore and .dowseignore, nested ones included', async () => {
    writeTree(root, { '.gitignore': 'skipme.txt\n', 'sub/.dowseignore': 'local.txt\n' });
    const watcher = await start();
    writeTree(root, {
      'skipme.txt': 'ignoredword',
      'sub/local.txt': 'ignoredword',
      'sub/skipme.txt': 'ignoredword',
      'sub/ok.txt': 'visibleword',
    });
    await hint(watcher, 'skipme.txt', 'sub/local.txt', 'sub/skipme.txt', 'sub/ok.txt');
    expect(find('ignoredword')).toEqual([]);
    expect(find('visibleword')).toEqual(['sub/ok.txt']);
  });

  it('reads the folder again when an ignore file changes', async () => {
    writeTree(root, { 'a.txt': 'plainword', 'b.log': 'logword' });
    const watcher = await start();
    expect(find('logword')).toEqual(['b.log']);
    // The new rule hides a file that is already indexed. No hint names b.log.
    writeTree(root, { '.gitignore': '*.log\n' });
    await hint(watcher, '.gitignore');
    expect(find('logword')).toEqual([]);
    // Removing the rule brings it back, again without a hint for the file itself.
    rmSync(path.join(root, '.gitignore'));
    await hint(watcher, '.gitignore');
    expect(find('logword')).toEqual(['b.log']);
    // A nested ignore file does the same.
    writeTree(root, { 'sub/.dowseignore': '*.md\n', 'sub/x.md': 'mdword' });
    await hint(watcher, 'sub/.dowseignore');
    expect(find('mdword')).toEqual([]);
  });
});

describe('bursts, errors and lost hints', () => {
  it('reads the whole folder again when one batch has too many paths', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start({ burstLimit: 5, verbose: true });
    // Ten files change, and only the hints for the last few arrive before the limit is passed.
    for (let i = 0; i < 10; i++) writeTree(root, { [`f${i}.txt`]: `burstword ${i}` });
    for (let i = 0; i < 6; i++) source.emit(root, `f${i}.txt`);
    clock.advance(500);
    await watcher.idle();
    expect(find('burstword')).toHaveLength(10); // files nobody mentioned were found too
    expect(log.join('\n')).toContain('more than 5 paths changed at once');
  });

  it('reads the folder again when the system names no path', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start({ verbose: true });
    writeTree(root, { 'late.txt': 'lateword' });
    await hint(watcher, null);
    expect(find('lateword')).toEqual(['late.txt']);
    expect(log.join('\n')).toContain('the system did not name the changed path');
  });

  it('starts a new watch and reads the folder again after a watch error', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start();
    writeTree(root, { 'missed.txt': 'missedword' });
    source.fail(root, 'ENOSPC: too many watches');
    clock.advance(500);
    await watcher.idle();
    expect(warnings.join('\n')).toContain('watch error');
    expect(find('missedword')).toEqual(['missed.txt']);
    expect(source.registrations).toHaveLength(2);
    expect(source.registrations[0]?.closed).toBe(true);
    expect(source.open(root)).toHaveLength(1);
    // The new watch works.
    writeTree(root, { 'after.txt': 'afterword' });
    await hint(watcher, 'after.txt');
    expect(find('afterword')).toEqual(['after.txt']);
  });

  it('drops a folder it can no longer watch and carries on with the others', async () => {
    const other = tempDir('dowse-watch-other-');
    writeTree(root, { 'a.txt': 'alpha' });
    writeTree(other, { 'b.txt': 'bravo' });
    source.failFor.add(root);
    const watcher = await start({}, [root, other]);
    expect(warnings.join('\n')).toContain(`cannot watch ${root}`);
    expect(watcher.watching).toEqual([other]);
    writeTree(other, { 'c.txt': 'charlieword' });
    source.emit(other, 'c.txt');
    clock.advance(500);
    await watcher.idle();
    expect(find('charlieword')).toEqual(['c.txt']);
  });

  it('says so when a watched folder disappears, keeps its index and keeps watching the rest', async () => {
    const other = tempDir('dowse-watch-other-');
    writeTree(root, { 'a.txt': 'alphaword' });
    writeTree(other, { 'b.txt': 'bravoword' });
    const watcher = await start({}, [root, other]);
    rmSync(root, { recursive: true, force: true });
    source.emit(root, 'a.txt');
    writeTree(other, { 'c.txt': 'charlieword' });
    source.emit(other, 'c.txt');
    clock.advance(500);
    await watcher.idle();
    expect(warnings.join('\n')).toContain('is gone or cannot be read');
    expect(warnings.join('\n')).toContain(other); // still watching
    expect(watcher.watching).toEqual([other]);
    expect(find('alphaword')).toEqual(['a.txt']); // not wiped: the drive may only be unplugged
    expect(find('charlieword')).toEqual(['c.txt']);
  });

  it('runs a periodic pass when asked to, to catch hints that were lost', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start({ rescanEveryMs: 60_000, verbose: true });
    writeTree(root, { 'lost.txt': 'lostword' }); // no hint at all
    clock.advance(59_000);
    await watcher.idle();
    expect(find('lostword')).toEqual([]);
    clock.advance(2_000 + 500);
    await watcher.idle();
    expect(find('lostword')).toEqual(['lost.txt']);
    expect(log.join('\n')).toContain('periodic check');
  });

  it('does not lose a change when processing a batch throws', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start();
    writeTree(root, { 'b.txt': 'recoverword' });
    const original = store.findFile.bind(store);
    let failed = false;
    store.findFile = (...args) => {
      if (!failed) {
        failed = true;
        throw new Error('database is busy');
      }
      return original(...args);
    };
    await hint(watcher, 'b.txt');
    store.findFile = original;
    expect(warnings.join('\n')).toContain('database is busy');
    expect(find('recoverword')).toEqual(['b.txt']); // the folder was read again
  });
});

describe('stopping', () => {
  it('closes the watches, drops what has not been batched and ignores later hints', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start();
    writeTree(root, { 'late.txt': 'lateword' });
    source.emit(root, 'late.txt');
    await watcher.stop();
    expect(source.registrations.every((r) => r.closed)).toBe(true);
    clock.advance(5000);
    await watcher.idle();
    expect(find('lateword')).toEqual([]);
    expect(watcher.batchCount).toBe(0);
  });

  it('finishes the batch that is running before stop() returns', async () => {
    writeTree(root, { 'a.txt': 'alpha' });
    const watcher = await start();
    for (let i = 0; i < 20; i++) writeTree(root, { [`g${i}.txt`]: `stopword ${i}` });
    for (let i = 0; i < 20; i++) source.emit(root, `g${i}.txt`);
    clock.advance(500); // the batch starts here, without being awaited
    await watcher.stop();
    expect(find('stopword')).toHaveLength(20);
  });
});
