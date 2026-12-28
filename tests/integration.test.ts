import { existsSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';

let home: string;
let tree: string;

beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-tree-');
});
afterEach(cleanupTempDirs);

const run = (
  args: string[],
  extra: { cwd?: string; stdinIsTTY?: boolean; answer?: boolean } = {},
) => dowse(args, { home, ...extra });

function sampleTree(): void {
  writeTree(tree, {
    'docs/notes.md':
      'Meeting notes\n\nThe quarterly budget review is on Friday.\nBring the travel receipts.\n',
    'docs/plan.txt':
      'Project plan\nstep one: gather requirements\nstep two: write the zoning proposal\n',
    'src/app.ts': 'export function configure() {\n  return "configuration loaded";\n}\n',
    '.gitignore': 'ignored-dir/\n*.log\n',
    'ignored-dir/hidden.txt': 'uniqueignoredword lives here',
    'debug.log': 'uniquelogword in a log',
    '.env': 'API_TOKEN=uniquesecretword-not-a-real-token',
    'keys/server.pem': 'uniquepemword fake certificate body',
    'node_modules/pkg/index.js': 'uniquenodemodulesword',
    'blob.dat': Buffer.from([0x61, 0x62, 0x00, 0x63]),
  });
}

describe('dowse index and search', () => {
  it('indexes a tree and finds text at the expected lines', async () => {
    sampleTree();
    const idx = await run(['index', tree]);
    expect(idx.code).toBe(0);
    expect(idx.stdout).toContain('added 4'); // notes.md, plan.txt, app.ts, .gitignore
    expect(idx.stdout).toContain('binary 1');

    const res = await run(['search', 'budget']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('docs/notes.md:1-4');
    expect(res.stdout).toContain('[budget]');
  });

  it('reports exact lines for a match deep in a longer file', async () => {
    const lines = Array.from(
      { length: 400 },
      (_, i) => `ordinary line number ${i + 1} filler text here`,
    );
    lines[299] = 'the needleword is only on line 300';
    writeTree(tree, { 'long.txt': lines.join('\n') });
    await run(['index', tree]);
    const res = await run(['search', 'needleword', '--json']);
    const json = JSON.parse(res.stdout) as { startLine: number; endLine: number; path: string }[];
    expect(json).toHaveLength(1);
    expect(json[0]?.path).toBe('long.txt');
    expect(json[0]?.startLine).toBeLessThanOrEqual(300);
    expect(json[0]?.endLine).toBeGreaterThanOrEqual(300);
  });

  it('does not index gitignored files, secrets, node_modules or binary files', async () => {
    sampleTree();
    await run(['index', tree]);
    for (const word of [
      'uniqueignoredword',
      'uniquelogword',
      'uniquesecretword',
      'uniquepemword',
      'uniquenodemodulesword',
    ]) {
      const res = await run(['search', word]);
      expect(res.stdout, word).toContain('No results');
    }
  });

  it('matches every word (AND), phrases and prefixes', async () => {
    sampleTree();
    await run(['index', tree]);
    expect((await run(['search', 'quarterly', 'budget'])).stdout).toContain('docs/notes.md');
    expect((await run(['search', 'quarterly', 'zoning'])).stdout).toContain('No results');
    expect((await run(['search', '"budget review"'])).stdout).toContain('docs/notes.md');
    expect((await run(['search', '"review budget"'])).stdout).toContain('No results');
    expect((await run(['search', 'config*'])).stdout).toContain('src/app.ts');
  });

  it('never fails on nasty queries', async () => {
    sampleTree();
    await run(['index', tree]);
    for (const q of [
      'a AND (b',
      '"',
      "'; DROP TABLE chunks; --",
      'NEAR(a b)',
      'col:x -y',
      '*',
      'foo"bar',
    ]) {
      const res = await run(['search', q]);
      expect([0, 2], q).toContain(res.code);
      expect(res.stderr, q).not.toMatch(/syntax|fts5|sqlite/i);
    }
    const onlyPunctuation = await run(['search', '()', '---', '--', '*']);
    expect(onlyPunctuation.code).toBe(2);
  });

  it('prints a clear message and exit code 0 when nothing matches', async () => {
    sampleTree();
    await run(['index', tree]);
    const res = await run(['search', 'zzzznotthere']);
    expect(res).toMatchObject({ code: 0 });
    expect(res.stdout).toContain('No results for: zzzznotthere');
    expect(JSON.parse((await run(['search', 'zzzznotthere', '--json'])).stdout)).toEqual([]);
  });

  it('says so when nothing has been indexed yet', async () => {
    const res = await run(['search', 'anything']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Nothing is indexed yet');
  });

  it('honours --limit and rejects bad values with exit code 2', async () => {
    writeTree(
      tree,
      Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.txt`, 'commonword here'])),
    );
    await run(['index', tree]);
    const json = JSON.parse(
      (await run(['search', 'commonword', '--limit', '2', '--json'])).stdout,
    ) as unknown[];
    expect(json).toHaveLength(2);
    expect((await run(['search', 'x', '--limit', '0'])).code).toBe(2);
    expect((await run(['search', 'x', '--limit', 'abc'])).code).toBe(2);
  });

  it('prints stable JSON objects', async () => {
    sampleTree();
    await run(['index', tree]);
    const res = await run(['search', 'budget', '--json']);
    const [hit] = JSON.parse(res.stdout) as Record<string, unknown>[];
    expect(Object.keys(hit ?? {})).toEqual([
      'rank',
      'path',
      'root',
      'absolutePath',
      'startLine',
      'endLine',
      'location',
      'score',
      'snippet',
      'mode',
    ]);
    expect(hit).toMatchObject({ rank: 1, path: 'docs/notes.md', root: tree });
    expect(hit?.absolutePath).toBe(path.join(tree, 'docs', 'notes.md'));
  });

  it('does not put colour codes or control characters in piped output', async () => {
    writeTree(tree, { 'x.txt': 'safeword \u001b[31mred\u001b[0m and \u0007bell end' });
    await run(['index', tree]);
    const res = await run(['search', 'safeword']);
    // eslint-disable-next-line no-control-regex
    expect(res.stdout).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
  });

  it('limits results with --path', async () => {
    writeTree(tree, { 'a/one.txt': 'scopedword a', 'b/two.txt': 'scopedword b' });
    await run(['index', tree]);
    const res = await run(['search', 'scopedword', '--path', path.join(tree, 'a'), '--json']);
    const hits = JSON.parse(res.stdout) as { path: string }[];
    expect(hits.map((h) => h.path)).toEqual(['a/one.txt']);
    const rel = await run(['search', 'scopedword', '--path', 'b', '--json'], { cwd: tree });
    expect((JSON.parse(rel.stdout) as { path: string }[]).map((h) => h.path)).toEqual([
      'b/two.txt',
    ]);
  });

  it('reads CRLF files, a BOM and non-ASCII text with correct line numbers', async () => {
    writeTree(tree, {
      'win.txt': Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('first line\r\nsecond line\r\nnaïve café zebrafish\r\n'),
      ]),
    });
    await run(['index', tree]);
    const [hit] = JSON.parse((await run(['search', 'naive cafe', '--json'])).stdout) as {
      startLine: number;
      snippet: string;
    }[];
    expect(hit?.startLine).toBe(1);
    expect(hit?.snippet).toContain('[naïve] [café]');
    expect(JSON.parse((await run(['search', 'first', '--json'])).stdout)).toHaveLength(1); // BOM did not glue to the first word
  });

  it('counts files that are not valid UTF-8 and files over the size cap', async () => {
    writeTree(tree, {
      'ok.txt': 'fine text',
      'latin1.txt': Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x74, 0x65, 0x78, 0x74]),
      'big.txt': 'x '.repeat(5000),
    });
    const res = await run(['index', '--max-file-size', '1k', tree]);
    expect(res.stdout).toContain('added 1');
    expect(res.stdout).toContain('not valid UTF-8 1');
    expect(res.stdout).toContain('too large 1');
  });

  it('rejects bad index usage', async () => {
    expect((await run(['index'])).code).toBe(2);
    expect((await run(['index', '--max-file-size', 'lots', tree])).code).toBe(2);
    const missing = await run(['index', path.join(tree, 'nope')]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('does not exist');
    expect(missing.stderr.trim().split('\n')).toHaveLength(1);
    writeTree(tree, { 'file.txt': 'x' });
    expect((await run(['index', path.join(tree, 'file.txt')])).code).toBe(1);
  });
});

describe('incremental indexing', () => {
  it('reports everything unchanged on a second run', async () => {
    sampleTree();
    await run(['index', tree]);
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('added 0, updated 0, unchanged 4, removed 0');
  });

  it('updates an edited file and keeps the rest', async () => {
    sampleTree();
    await run(['index', tree]);
    writeFileSync(
      path.join(tree, 'docs', 'notes.md'),
      'Replaced contents about the harvest festival.\n',
    );
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('added 0, updated 1, unchanged 3, removed 0');
    expect((await run(['search', 'budget'])).stdout).toContain('No results');
    expect((await run(['search', 'harvest'])).stdout).toContain('docs/notes.md');
  });

  it('only updates the stored time when the content did not change', async () => {
    sampleTree();
    await run(['index', tree]);
    const file = path.join(tree, 'docs', 'notes.md');
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('updated 0');
    expect(again.stdout).toContain('unchanged 4');
    const third = await run(['index', tree]);
    expect(third.stdout).toContain('unchanged 4');
  });

  it('removes deleted files from the index and from search', async () => {
    sampleTree();
    await run(['index', tree]);
    rmSync(path.join(tree, 'docs', 'plan.txt'));
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('removed 1');
    expect((await run(['search', 'zoning'])).stdout).toContain('No results');
  });

  it('removes a file from the index when it becomes binary or too large', async () => {
    writeTree(tree, { 'a.txt': 'becomes binary soon', 'b.txt': 'stays' });
    await run(['index', tree]);
    writeFileSync(path.join(tree, 'a.txt'), Buffer.from([0x61, 0x00, 0x62, 0x63, 0x64]));
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('removed 1');
    expect((await run(['search', 'binary'])).stdout).toContain('No results');
  });

  it('picks up new files', async () => {
    sampleTree();
    await run(['index', tree]);
    writeTree(tree, { 'docs/new.md': 'a brand new addition about lanterns' });
    const again = await run(['index', tree]);
    expect(again.stdout).toContain('added 1');
    expect((await run(['search', 'lanterns'])).stdout).toContain('docs/new.md');
  });

  it('does not index a symlink that points outside the root', async (ctx) => {
    const outside = tempDir('dowse-outside-');
    writeFileSync(path.join(outside, 'secret.txt'), 'outsidelinkword');
    writeTree(tree, { 'real.txt': 'realword' });
    try {
      symlinkSync(path.join(outside, 'secret.txt'), path.join(tree, 'link.txt'));
      symlinkSync(outside, path.join(tree, 'linkdir'), 'dir');
    } catch {
      ctx.skip(); // creating symlinks needs a privilege on some Windows setups
    }
    const res = await run(['index', tree]);
    expect(res.stdout).toContain('symlink 2');
    expect((await run(['search', 'outsidelinkword'])).stdout).toContain('No results');
    expect((await run(['search', 'realword'])).stdout).toContain('real.txt');
  });

  it('keeps the data folder itself out of the index', async () => {
    const root = tempDir('dowse-root-');
    const nestedHome = path.join(root, '.dowse-data');
    writeTree(root, { 'a.txt': 'plainword' });
    const res = await dowse(['index', root], { home: nestedHome });
    expect(res.stdout).toContain('added 1');
    const again = await dowse(['index', root], { home: nestedHome });
    expect(again.stdout).toContain('added 0');
  });
});

describe('roots, status and forget', () => {
  it('keeps two roots side by side and shows full paths when there are several', async () => {
    const other = tempDir('dowse-tree2-');
    writeTree(tree, { 'one.txt': 'sharedword first' });
    writeTree(other, { 'two.txt': 'sharedword second' });
    await run(['index', tree, other]);
    const res = await run(['search', 'sharedword', '--json']);
    const hits = JSON.parse(res.stdout) as { root: string }[];
    expect(hits.map((h) => h.root).sort()).toEqual([tree, other].sort());
    const human = await run(['search', 'sharedword']);
    expect(human.stdout).toContain(path.join(tree, 'one.txt'));
  });

  it('shows status on a setup that was never indexed, without creating anything', async () => {
    const res = await run(['status']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(home);
    expect(res.stdout).toContain('nothing yet');
    expect(existsSync(path.join(home, 'dowse.db'))).toBe(false);
  });

  it('shows counts, paths and the last index time', async () => {
    sampleTree();
    await run(['index', tree]);
    const res = await run(['status']);
    expect(res.stdout).toContain(path.join(home, 'dowse.db'));
    expect(res.stdout).toMatch(/Schema version:\s+3/);
    expect(res.stdout).toMatch(/Folders:\s+1/);
    expect(res.stdout).toMatch(/Files:\s+4/);
    expect(res.stdout).toMatch(/Last indexed:\s+\d{4}-\d{2}-\d{2}T/);
    expect(res.stdout).toContain(process.version);
    expect(res.stdout).toContain(tree);
  });

  it('forgets one root and leaves the other', async () => {
    const other = tempDir('dowse-tree2-');
    writeTree(tree, { 'one.txt': 'sharedword first' });
    writeTree(other, { 'two.txt': 'sharedword second' });
    await run(['index', tree, other]);
    const res = await run(['forget', tree]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Removed');
    const hits = JSON.parse((await run(['search', 'sharedword', '--json'])).stdout) as {
      root: string;
    }[];
    expect(hits.map((h) => h.root)).toEqual([other]);
  });

  it('forgets a root whose folder was deleted', async () => {
    writeTree(tree, { 'one.txt': 'goneword' });
    await run(['index', tree]);
    rmSync(tree, { recursive: true, force: true });
    expect((await run(['forget', tree])).code).toBe(0);
    expect((await run(['search', 'goneword'])).stdout).toContain('No results');
  });

  it('reports an unknown folder with exit code 1 and lists the known ones', async () => {
    writeTree(tree, { 'one.txt': 'x' });
    await run(['index', tree]);
    const sub = path.join(tree, 'sub');
    mkdirSync(sub);
    const res = await run(['forget', sub]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('not an indexed folder');
    expect(res.stderr).toContain(tree);
  });

  it('forget --all refuses to run without a terminal or --yes', async () => {
    writeTree(tree, { 'one.txt': 'keepword' });
    await run(['index', tree]);
    const res = await run(['forget', '--all']);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--yes');
    expect((await run(['search', 'keepword'])).stdout).toContain('one.txt');
  });

  it('forget --all asks on a terminal, and only acts on a yes', async () => {
    writeTree(tree, { 'one.txt': 'keepword' });
    await run(['index', tree]);
    const no = await run(['forget', '--all'], { stdinIsTTY: true, answer: false });
    expect(no.stdout).toContain('Nothing was removed');
    expect((await run(['search', 'keepword'])).stdout).toContain('one.txt');
    const yes = await run(['forget', '--all'], { stdinIsTTY: true, answer: true });
    expect(yes.stdout).toContain('Removed 1 folders');
    expect((await run(['search', 'keepword'])).stdout).toContain('No results');
  });

  it('forget --all --yes needs no questions', async () => {
    writeTree(tree, { 'one.txt': 'keepword' });
    await run(['index', tree]);
    expect((await run(['forget', '--all', '--yes'])).code).toBe(0);
    expect((await run(['status'])).stdout).toMatch(/Files:\s+0/);
  });

  it('rejects bad forget usage', async () => {
    writeTree(tree, { 'one.txt': 'x' });
    await run(['index', tree]);
    expect((await run(['forget'])).code).toBe(2);
    expect((await run(['forget', '--all', tree])).code).toBe(2);
    expect((await run(['forget', '--yes', tree])).code).toBe(2);
  });
});

describe('cli behaviour', () => {
  it('prints help and the version', async () => {
    expect((await run(['--help'])).stdout).toContain('dowse index');
    expect((await run([])).code).toBe(0);
    expect((await run(['--version'])).stdout).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('exits with 2 and one line for unknown commands and options', async () => {
    const res = await run(['frobnicate']);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown command 'frobnicate'");
    expect((await run(['search', '--nope', 'x'])).code).toBe(2);
    expect((await run(['status', 'extra'])).code).toBe(2);
  });

  it('shows a one-line error without a stack unless DOWSE_DEBUG is set', async () => {
    const dbDir = path.join(home, 'blocked');
    writeFileSync(dbDir, 'a file where the data folder should be');
    const quiet = await dowse(['index', tree], { home: dbDir });
    expect(quiet.code).toBe(1);
    expect(quiet.stderr.trim().split('\n')).toHaveLength(1);
    expect(quiet.stderr).not.toMatch(/\n\s+at /);
    const loud = await dowse(['index', tree], { home: dbDir, env: { DOWSE_DEBUG: '1' } });
    expect(loud.code).toBe(1);
    expect(loud.stderr).toMatch(/\n\s+at /);
  });
});
