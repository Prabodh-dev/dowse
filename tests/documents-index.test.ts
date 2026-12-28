import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeProvider } from '../src/embed/fake.js';
import { createDefaultExtractors } from '../src/extract/defaults.js';
import { DocumentExtractor } from '../src/extract/documents.js';
import { PlainTextExtractor } from '../src/extract/text.js';
import { DEFAULT_DOCUMENT_LIMITS } from '../src/extract/types.js';
import { indexRoot } from '../src/indexer.js';
import { SqliteStore } from '../src/store/sqlite.js';
import { Watcher } from '../src/watch/watcher.js';
import { FIXTURES, fixture } from './documents-helpers.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';
import { FakeClock, FakeSource } from './watch-helpers.js';

let home: string;
let tree: string;
beforeEach(() => {
  home = tempDir('dowse-home-');
  tree = tempDir('dowse-docs-');
});
afterEach(cleanupTempDirs);

const run = (args: string[]) => dowse(args, { home, embedders: fakeProvider() });

function copyFixtures(names: string[], to = tree): void {
  for (const name of names) copyFileSync(path.join(FIXTURES, name), path.join(to, name));
}

const ALL = readdirSync(FIXTURES).filter((n) => /\.(pdf|docx)$/.test(n));

describe('indexing documents', () => {
  it('indexes PDF and Word files and counts what it skipped by reason', async () => {
    copyFixtures(ALL);
    writeTree(tree, { 'notes.md': 'plain text about the ferry\n' });
    const res = await run(['index', '--no-embed', '--verbose', tree]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('added 8, updated 0, unchanged 0, removed 0');
    expect(res.stdout).toContain('skipped 3: password protected 2, no text layer (scanned) 1');
    // --verbose lists them.
    expect(res.stdout).toMatch(/encrypted\.pdf {2}\(password protected\)/);
    expect(res.stdout).toMatch(/protected\.docx {2}\(password protected\)/);
    expect(res.stdout).toMatch(/scanned\.pdf {2}\(no text layer \(scanned\)\)/);

    const quiet = await run(['index', '--no-embed', tree]);
    expect(quiet.stdout).toContain('skipped 3: password protected 2, no text layer (scanned) 1');
    expect(quiet.stdout).toContain('--verbose');
    expect(quiet.stdout).not.toContain('encrypted.pdf');
    expect(quiet.stdout).toContain('added 0, updated 0, unchanged 8');
  });

  it('reads a document again only when it changed', async () => {
    copyFixtures(['report.pdf']);
    const store = new SqliteStore(path.join(home, 'dowse.db'));
    const set = createDefaultExtractors();
    const opts = { maxFileSize: 1 << 20, maxDocumentSize: 50 << 20, extractors: set.extractors };
    expect((await indexRoot(store, tree, opts)).added).toBe(1);
    const again = await indexRoot(store, tree, opts);
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    // Same bytes, new modification time: the hash says nothing changed.
    const file = path.join(tree, 'report.pdf');
    const bytes = readFileSync(file);
    writeFileSync(file, bytes);
    expect((await indexRoot(store, tree, opts)).unchanged).toBe(1);
    // Different bytes: read again.
    writeFileSync(file, Buffer.concat([bytes, Buffer.from('\n% a comment line\n')]));
    expect((await indexRoot(store, tree, opts)).updated).toBe(1);
    await set.close();
    store.close();
  });

  it('reads documents again when the extractor version changes, and leaves text files alone', async () => {
    copyFixtures(['report.pdf', 'headings.docx']);
    writeTree(tree, { 'a.txt': 'plain words here\n' });
    const store = new SqliteStore(path.join(home, 'dowse.db'));
    const make = (chunkerId: string) => {
      const documents = new DocumentExtractor({ chunkerId });
      return { documents, extractors: [documents, new PlainTextExtractor()] };
    };
    const base = { maxFileSize: 1 << 20, maxDocumentSize: 50 << 20 };
    const first = make('sections:v1');
    expect(await indexRoot(store, tree, { ...base, extractors: first.extractors })).toMatchObject({
      added: 3,
    });
    expect(await indexRoot(store, tree, { ...base, extractors: first.extractors })).toMatchObject({
      unchanged: 3,
      updated: 0,
    });
    await first.documents.close();

    const second = make('sections:v2'); // a new version of the extractor settings
    const after = await indexRoot(store, tree, { ...base, extractors: second.extractors });
    expect(after).toMatchObject({ updated: 2, unchanged: 1, added: 0 });
    const stored = Object.fromEntries(
      store.listFiles(store.findRoot(tree)!.id).map((f) => [f.relPath, f.extractor]),
    );
    expect(stored['a.txt']).toBe('plain-text@1');
    expect(stored['report.pdf']).toBe(second.documents.name + '@' + second.documents.version);
    await second.documents.close();
    store.close();
  });

  it('does not start the document worker, or load a document library, for a text-only folder', async () => {
    writeTree(tree, {
      'a.md': 'alpha words\n',
      'b.ts': 'export const b = 1;\n',
      'c.txt': 'gamma\n',
    });
    const store = new SqliteStore(path.join(home, 'dowse.db'));
    const documents = new DocumentExtractor();
    await indexRoot(store, tree, {
      maxFileSize: 1 << 20,
      extractors: [documents, new PlainTextExtractor()],
    });
    expect(documents.workersStarted).toBe(0);
    copyFixtures(['report.pdf']);
    await indexRoot(store, tree, {
      maxFileSize: 1 << 20,
      extractors: [documents, new PlainTextExtractor()],
    });
    expect(documents.workersStarted).toBe(1);
    await documents.close();
    store.close();
  });

  it('applies the file size cap, which is 50 MiB for documents unless --max-file-size says otherwise', async () => {
    copyFixtures(['long.pdf', 'report.pdf']); // long.pdf is about 84 KiB
    writeTree(tree, { 'big.txt': 'x '.repeat(600_000) });
    const defaults = await run(['index', '--no-embed', tree]);
    // The text file is over 1 MiB and skipped; both documents are well under 50 MiB.
    expect(defaults.stdout).toContain('added 2, updated 0');
    expect(defaults.stdout).toContain('skipped 1: too large 1');
    await run(['forget', '--all', '--yes']);
    const capped = await run(['index', '--no-embed', '--max-file-size', '10k', tree]);
    expect(capped.stdout).toContain('added 1, updated 0'); // report.pdf (2 KiB)
    expect(capped.stdout).toContain('skipped 2: too large 2'); // long.pdf and big.txt
  });

  it('skips a PDF over the page limit and says so', async () => {
    copyFixtures(['long.pdf', 'report.pdf']);
    const res = await run(['index', '--no-embed', '--max-pages', '10', '--verbose', tree]);
    expect(res.stdout).toContain('added 1');
    expect(res.stdout).toContain('skipped 1: too many pages 1');
    expect(res.stdout).toMatch(/long\.pdf {2}\(too many pages\)/);
  });

  it('rejects limits that are not numbers', async () => {
    expect((await run(['index', '--max-pages', 'many', tree])).code).toBe(2);
    expect((await run(['index', '--doc-timeout', '0', tree])).code).toBe(2);
  });
});

describe('where a result is, in every search mode', () => {
  beforeEach(async () => {
    copyFixtures(['report.pdf', 'long.pdf', 'headings.docx', 'notes.docx']);
    writeTree(tree, { 'notes.md': 'line one\nline two mentions ferryman\nline three\n' });
    expect((await run(['index', tree])).code).toBe(0);
  });

  it('prints page numbers, heading paths and line ranges after the file name', async () => {
    const pdf = await run(['search', '--mode', 'keyword', 'wheelchairs']);
    expect(pdf.stdout).toMatch(/^1\. report\.pdf p\. 1 {2}\(score/m);
    const long = await run(['search', '--mode', 'keyword', 'waypoint30']);
    expect(long.stdout).toMatch(/^1\. long\.pdf p\. 30 {2}\(score/m);
    const docx = await run(['search', '--mode', 'keyword', 'scaffolding']);
    expect(docx.stdout).toMatch(/^1\. headings\.docx > Budget > Q2 {2}\(score/m);
    const lines = await run(['search', '--mode', 'keyword', 'ferryman']);
    expect(lines.stdout).toMatch(/^1\. notes\.md:1-3 {2}\(score/m);
  });

  it('does the same in semantic and hybrid mode', async () => {
    const kindFor = (file: string): string =>
      file.endsWith('.pdf') ? 'page' : file.endsWith('.docx') ? 'heading' : 'lines';
    for (const mode of ['semantic', 'hybrid']) {
      const res = await run([
        'search',
        '--mode',
        mode,
        '--json',
        '--limit',
        '30',
        '--chunks',
        'keeper',
      ]);
      const hits = JSON.parse(res.stdout) as { path: string; location: { kind: string } }[];
      expect(hits.length, mode).toBeGreaterThan(5);
      // Whatever the fake vectors rank first, every hit says where it is in the way its file type does.
      for (const hit of hits)
        expect(hit.location.kind, `${mode} ${hit.path}`).toBe(kindFor(hit.path));
    }
    const text = await run(['search', '--mode', 'hybrid', 'scaffolding']);
    expect(text.stdout).toMatch(/^1\. headings\.docx > Budget > Q2 {2}\(score/m);
    const long = await run(['search', '--mode', 'hybrid', 'waypoint30']);
    expect(long.stdout).toMatch(/^1\. long\.pdf p\. 30 {2}\(score/m);
    const sem = await run(['search', '--mode', 'semantic', '--chunks', '--limit', '3', 'anything']);
    expect(sem.stdout).toMatch(/^1\. \S+( p\. \d+| > [^(]+|:\d+(-\d+)?) {2}\(score/m);
  });

  it('keeps startLine and endLine for lines, and adds location for every kind of result', async () => {
    const res = await run([
      'search',
      '--mode',
      'keyword',
      '--json',
      '--limit',
      '30',
      'ferryman wheelchairs scaffolding',
    ]);
    // The AND query finds nothing across files, so search each word.
    expect(res.code).toBe(0);
    const get = async (word: string) =>
      (
        JSON.parse((await run(['search', '--mode', 'keyword', '--json', word])).stdout) as Record<
          string,
          unknown
        >[]
      )[0]!;
    expect(await get('ferryman')).toMatchObject({
      path: 'notes.md',
      startLine: 1,
      endLine: 3,
      location: { kind: 'lines', startLine: 1, endLine: 3 },
    });
    expect(await get('wheelchairs')).toMatchObject({
      path: 'report.pdf',
      startLine: null,
      endLine: null,
      location: { kind: 'page', page: 1 },
    });
    expect(await get('scaffolding')).toMatchObject({
      path: 'headings.docx',
      startLine: null,
      endLine: null,
      location: { kind: 'heading', path: ['Budget', 'Q2'] },
    });
  });
});

describe('the watcher and documents', () => {
  let clock: FakeClock;
  let source: FakeSource;
  let store: SqliteStore;
  let log: string[];
  const watchers: Watcher[] = [];

  beforeEach(() => {
    clock = new FakeClock();
    source = new FakeSource();
    store = new SqliteStore(path.join(home, 'dowse.db'));
    log = [];
  });
  afterEach(async () => {
    for (const w of watchers.splice(0)) await w.stop();
    store.close();
  });

  async function start(): Promise<Watcher> {
    writeTree(tree, { 'seed.txt': 'seed words' });
    await indexRoot(store, tree, { maxFileSize: 1 << 20 });
    const watcher = new Watcher({
      store,
      roots: [tree],
      source,
      clock,
      index: {
        maxFileSize: 1 << 20,
        maxDocumentSize: 50 << 20,
        limits: DEFAULT_DOCUMENT_LIMITS,
        excludeAbs: [home],
      },
      platform: process.platform,
      verbose: true,
      log: (line) => log.push(line),
    });
    watchers.push(watcher);
    watcher.start();
    return watcher;
  }

  const found = (word: string) =>
    store
      .search(`"${word}"`, { limit: 10 })
      .map((h) => h.relPath)
      .sort();

  it('indexes a PDF and a docx that appear, the same way the crawler would', async () => {
    const watcher = await start();
    copyFixtures(['report.pdf', 'headings.docx', 'encrypted.pdf', 'scanned.pdf']);
    for (const name of ['report.pdf', 'headings.docx', 'encrypted.pdf', 'scanned.pdf']) {
      source.emit(tree, name);
    }
    clock.advance(500);
    await watcher.idle();
    expect(found('wheelchairs')).toEqual(['report.pdf']);
    expect(found('scaffolding')).toEqual(['headings.docx']);
    expect(log.join('\n')).toContain('added 2');
    expect(log.join('\n')).toContain('skipped 2');
    expect(log.join('\n')).toContain('skipped encrypted.pdf (passwordProtected)');
  });

  it('tries a document again after the next quiet period when it is still being written', async () => {
    const watcher = await start();
    const whole = fixture('report.pdf');
    const target = path.join(tree, 'report.pdf');
    writeFileSync(target, whole.subarray(0, 700)); // the copy has only begun
    source.emit(tree, 'report.pdf');
    clock.advance(500);
    await watcher.idle();
    expect(found('wheelchairs')).toEqual([]);
    expect(log.join('\n')).toContain('could not be read yet');
    expect(log.join('\n')).toContain('will try again');
    // The copy finishes, and nobody sends another event: the retry finds it.
    writeFileSync(target, whole);
    clock.advance(500);
    await watcher.idle();
    expect(found('wheelchairs')).toEqual(['report.pdf']);
  });

  it('gives up on a document that stays corrupt after a few tries', async () => {
    const watcher = await start();
    writeFileSync(path.join(tree, 'broken.pdf'), 'this is not a pdf');
    source.emit(tree, 'broken.pdf');
    for (let i = 0; i < 6; i++) {
      clock.advance(500);
      await watcher.idle();
    }
    expect(log.filter((l) => l.includes('will try again'))).toHaveLength(3);
    expect(found('pdf')).toEqual([]);
  });
});

describe('module boundaries for the document libraries', () => {
  it('only the worker, the PDF reader and the docx reader import them, and only dynamically from outside', () => {
    const srcDir = path.join(import.meta.dirname, '..', 'src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (full.endsWith('.ts')) files.push(full);
      }
    };
    walk(srcDir);
    const rel = (f: string) => path.relative(srcDir, f).split(path.sep).join('/');
    const staticImport = (source: string, pattern: string) =>
      new RegExp(`^\\s*import[^;]*from\\s+'${pattern}'`, 'm').test(source);
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const name = rel(file);
      if (staticImport(source, 'unpdf') || staticImport(source, 'fflate')) {
        // fflate is imported by the docx reader, which is only ever loaded by the worker.
        if (name !== 'extract/docx.ts')
          offenders.push(`${name}: static import of a document library`);
      }
      if (
        staticImport(source, '\\./(pdf|docx)\\.js') ||
        staticImport(source, '\\.\\./extract/(pdf|docx)\\.js')
      ) {
        offenders.push(`${name}: static import of a reader`);
      }
    }
    expect(offenders).toEqual([]);
    // The readers themselves are loaded with import() in the worker.
    expect(readFileSync(path.join(srcDir, 'extract', 'documentWorker.ts'), 'utf8')).toMatch(
      /await import\('\.\/pdf\.js'\)/,
    );
    expect(readFileSync(path.join(srcDir, 'extract', 'pdf.ts'), 'utf8')).toMatch(
      /await import\('unpdf'\)/,
    );
  });
});
