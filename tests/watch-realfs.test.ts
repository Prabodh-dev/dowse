import Database from 'better-sqlite3';
import { mkdirSync, renameSync as rename, rmSync as remove, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeProvider } from '../src/embed/fake.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';
import { eventually, startWatch, type RunningWatch } from './watch-helpers.js';

// These tests use the real fs.watch and the real clock on whatever system they run on. They wait
// for results by polling, with a generous limit, and never sleep for a fixed time.
const LIMIT = 15_000;

// Windows can refuse to rename or remove a folder for a moment while it is being watched
// (EPERM, EBUSY). Trying again is what any program does there.
function renameSync(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function rmSync(target: string, options: { recursive?: boolean } = {}): void {
  remove(target, { ...options, force: true, maxRetries: 20, retryDelay: 100 });
}

let home: string;
let tree: string;
let watcher: RunningWatch | undefined;

beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-tree-');
});
afterEach(async () => {
  await watcher?.stop();
  watcher = undefined;
  cleanupTempDirs();
});

async function search(word: string): Promise<string[]> {
  const res = await dowse(['search', '--mode', 'keyword', '--json', word], {
    home,
    embedders: fakeProvider(),
  });
  return (JSON.parse(res.stdout) as { path: string }[]).map((h) => h.path).sort();
}

const found = (word: string, expected: string[]) =>
  eventually(
    async () => JSON.stringify(await search(word)) === JSON.stringify(expected),
    LIMIT,
    `"${word}" to be found in ${JSON.stringify(expected)}`,
  );

async function begin(files: Record<string, string> = { 'start.txt': 'startword' }): Promise<void> {
  writeTree(tree, files);
  watcher = startWatch(['--no-embed', '--debounce', '100', tree], {
    home,
    embedders: fakeProvider(),
  });
  await watcher.ready();
}

/** Waits for a batch that is known to come after everything done so far. */
async function barrier(name: string): Promise<void> {
  writeFileSync(path.join(tree, `${name}.txt`), `${name}marker`);
  await found(`${name}marker`, [`${name}.txt`]);
}

describe('the real file system watcher', () => {
  it('follows a file that is created, edited, renamed and deleted', async () => {
    await begin();
    writeFileSync(path.join(tree, 'note.txt'), 'harbourword lamp');
    await found('harbourword', ['note.txt']);

    writeFileSync(path.join(tree, 'note.txt'), 'harbourword beaconword tower');
    await found('beaconword', ['note.txt']);
    await found('lamp', []);

    renameSync(path.join(tree, 'note.txt'), path.join(tree, 'renamed.txt'));
    await found('beaconword', ['renamed.txt']);

    rmSync(path.join(tree, 'renamed.txt'));
    await found('beaconword', []);
    await found('harbourword', []);
  });

  it('follows an editor that saves through a temporary file and a rename', async () => {
    await begin({ 'essay.txt': 'draftword' });
    writeFileSync(path.join(tree, 'essay.txt.tmp'), 'finalword version of the essay');
    renameSync(path.join(tree, 'essay.txt.tmp'), path.join(tree, 'essay.txt'));
    await found('finalword', ['essay.txt']);
    await found('draftword', []);
    await barrier('afteredit');
    expect(await search('essay')).toEqual(['essay.txt']);
  });

  it('never indexes a secret or an ignored file that appears, and indexes the others', async () => {
    await begin({ '.gitignore': 'ignoredfile.txt\n', 'start.txt': 'startword' });
    writeTree(tree, {
      '.env': 'secretword=1',
      'server.pem': 'secretword',
      'config/credentials.json': 'secretword',
      'ignoredfile.txt': 'ignoredword',
      'visible.txt': 'visibleword',
    });
    await found('visibleword', ['visible.txt']);
    await barrier('later');
    expect(await search('secretword')).toEqual([]);
    expect(await search('ignoredword')).toEqual([]);
  });

  it('indexes the files of a folder that is created with files inside it', async () => {
    await begin();
    mkdirSync(path.join(tree, 'new', 'deeper'), { recursive: true });
    writeFileSync(path.join(tree, 'new', 'deeper', 'inner.txt'), 'innerword');
    await found('innerword', ['new/deeper/inner.txt']);
    writeFileSync(path.join(tree, 'new', 'deeper', 'later.txt'), 'laterword');
    await found('laterword', ['new/deeper/later.txt']);
  });

  it('follows a folder that is renamed and one that is deleted', async () => {
    await begin({ 'old/one.txt': 'oneword', 'gone/two.txt': 'twoword' });
    renameSync(path.join(tree, 'old'), path.join(tree, 'moved'));
    await found('oneword', ['moved/one.txt']);
    rmSync(path.join(tree, 'gone'), { recursive: true });
    await found('twoword', []);
  });

  it('applies a new .gitignore to files that are already indexed', async () => {
    await begin({ 'a.log': 'logword', 'b.txt': 'textword' });
    await found('logword', ['a.log']);
    writeFileSync(path.join(tree, '.gitignore'), '*.log\n');
    await found('logword', []);
    await found('textword', ['b.txt']);
  });

  it('stops on Ctrl+C with exit code 0 and leaves a healthy database and no lock', async () => {
    await begin();
    writeFileSync(path.join(tree, 'x.txt'), 'xword');
    await found('xword', ['x.txt']);
    const result = await watcher!.stop();
    watcher = undefined;
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Stopped.');
    const db = new Database(path.join(home, 'dowse.db'), { readonly: true });
    try {
      expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    } finally {
      db.close();
    }
    expect((await dowse(['status'], { home })).stdout).toMatch(/Watcher:\s+not running/);
  });
});
