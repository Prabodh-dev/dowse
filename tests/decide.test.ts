import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Rules } from '../src/crawl/classify.js';
import { createDefaultFilter } from '../src/crawl/defaults.js';
import { DecisionCache, decidePath, type PathDecision } from '../src/crawl/decide.js';
import { walk, type WalkEvent } from '../src/crawl/walk.js';
import { cleanupTempDirs, tempDir, writeTree } from './helpers.js';

afterEach(cleanupTempDirs);

const MAX = 50;

function rulesFor(excluded: string[] = []): Rules {
  return {
    isDefaultIgnored: createDefaultFilter(),
    excluded: new Set(excluded.map((p) => path.resolve(p))),
    maxFileSize: MAX,
  };
}

const decide = (root: string, rel: string, rules = rulesFor(), caseInsensitive = false) =>
  decidePath({ root, rules, caseInsensitive, cache: new DecisionCache() }, rel);

/** Every path below a folder, folders included, with "/" separators. */
function everything(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const here = rel === '' ? entry.name : `${rel}/${entry.name}`;
    out.push(here);
    if (entry.isDirectory()) out.push(...everything(root, here));
  }
  return out.sort();
}

async function crawl(root: string): Promise<WalkEvent[]> {
  const events: WalkEvent[] = [];
  for await (const e of walk({ root, maxFileSize: MAX })) events.push(e);
  return events;
}

/** A tree that has a bit of everything the rules talk about. */
function buildTree(root: string): void {
  writeTree(root, {
    'readme.md': 'hello',
    'docs/guide.txt': 'guide',
    'docs/drafts/secret-plan.txt': 'plan',
    'docs/.gitignore': 'drafts/\n*.tmp\n',
    'docs/notes.tmp': 'temporary',
    'docs/deep/more.txt': 'more',
    'docs/deep/.dowseignore': 'more.txt\n!keep.tmp\n',
    'docs/deep/keep.tmp': 'a deeper file can re-include',
    '.gitignore': 'build-output.txt\nlogs/\n',
    'build-output.txt': 'x',
    'logs/today.log': 'log',
    '.env': 'KEY=value',
    '.env.local': 'KEY=value',
    'config/credentials.json': '{}',
    'keys/server.pem': 'pem',
    'keys/readme.txt': 'about the keys',
    'node_modules/pkg/index.js': 'module.exports = 1',
    '.git/config': '[core]',
    'big.txt': 'x'.repeat(MAX + 10),
    'small.txt': 'x'.repeat(MAX),
    'src/index.ts': 'export {}',
    'src/.ssh/id_rsa': 'private',
    'build/out.js': 'built',
    'a.b/c d/e f.txt': 'odd names',
    '日本語/ファイル.txt': 'unicode',
  });
  mkdirSync(path.join(root, 'empty'));
}

describe('decidePath and the crawler agree', () => {
  it('on every path of a tree with ignore files, secrets, size caps and odd names', async () => {
    const root = tempDir();
    buildTree(root);
    const events = await crawl(root);
    const crawled = new Set(events.flatMap((e) => (e.kind === 'file' ? [e.relPath] : [])));
    const skipped = new Map(
      events.flatMap((e) => (e.kind === 'skip' ? [[e.relPath, e.reason]] : [])),
    );
    expect(crawled.size).toBeGreaterThan(5);
    expect(skipped.get('big.txt')).toBe('tooLarge');

    const table: string[] = [];
    for (const rel of everything(root)) {
      const d = await decide(root, rel);
      const abs = path.join(root, ...rel.split('/'));
      // A path is something the crawler would index exactly when the watcher would index it.
      expect(d.kind === 'file', `${rel}: ${d.kind}`).toBe(crawled.has(rel));
      if (skipped.has(rel)) {
        expect(d).toMatchObject({ kind: 'skip', reason: skipped.get(rel) });
      }
      if (d.kind === 'file') expect(d.absPath).toBe(abs);
      table.push(`${rel} -> ${d.kind}`);
    }
    // The table, written out once, is the documentation of the rules.
    expect(table).toContain('.env -> ignored');
    expect(table).toContain('.env.local -> ignored');
    expect(table).toContain('config/credentials.json -> ignored');
    expect(table).toContain('keys/server.pem -> ignored');
    expect(table).toContain('keys/readme.txt -> file');
    expect(table).toContain('node_modules/pkg/index.js -> ignored');
    expect(table).toContain('.git/config -> ignored');
    expect(table).toContain('src/.ssh/id_rsa -> ignored');
    expect(table).toContain('build/out.js -> ignored');
    expect(table).toContain('build-output.txt -> ignored');
    expect(table).toContain('logs/today.log -> ignored');
    expect(table).toContain('docs/drafts/secret-plan.txt -> ignored');
    expect(table).toContain('docs/notes.tmp -> ignored');
    expect(table).toContain('docs/deep/more.txt -> ignored');
    expect(table).toContain('docs/deep/keep.tmp -> file');
    expect(table).toContain('big.txt -> skip');
    expect(table).toContain('small.txt -> file');
    expect(table).toContain('a.b/c d/e f.txt -> file');
    expect(table).toContain('日本語/ファイル.txt -> file');
    expect(table).toContain('empty -> dir');
    expect(table).toContain('docs -> dir');
  });

  it('on a data folder inside the root that must never be entered', async () => {
    const root = tempDir();
    writeTree(root, {
      'a.txt': 'a',
      '.dowse-data/dowse.db': 'db',
      '.dowse-data/models/m.bin': 'm',
    });
    const rules = rulesFor([path.join(root, '.dowse-data')]);
    const events: WalkEvent[] = [];
    for await (const e of walk({
      root,
      maxFileSize: MAX,
      excludeAbs: [path.join(root, '.dowse-data')],
    })) {
      events.push(e);
    }
    expect(events.filter((e) => e.kind === 'file').map((e) => e.relPath)).toEqual(['a.txt']);
    expect((await decide(root, '.dowse-data/dowse.db', rules)).kind).toBe('ignored');
    expect((await decide(root, '.dowse-data/models/m.bin', rules)).kind).toBe('ignored');
    expect((await decide(root, 'a.txt', rules)).kind).toBe('file');
  });

  it('on symbolic links and on paths below them', async (ctx) => {
    const base = tempDir();
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.txt'), 'outside');
    writeFileSync(path.join(root, 'real.txt'), 'real');
    try {
      symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link-file.txt'));
      symlinkSync(outside, path.join(root, 'link-dir'), 'dir');
    } catch {
      ctx.skip(); // Windows without the privilege to make links
    }
    expect(await decide(root, 'real.txt')).toMatchObject({ kind: 'file' });
    expect(await decide(root, 'link-file.txt')).toMatchObject({ kind: 'skip', reason: 'symlink' });
    expect(await decide(root, 'link-dir')).toMatchObject({ kind: 'skip', reason: 'symlink' });
    // The file behind a linked folder is never reached through the link.
    expect(await decide(root, 'link-dir/secret.txt')).toMatchObject({
      kind: 'skip',
      reason: 'symlink',
      relPath: 'link-dir',
    });
  });
});

describe('decidePath on single paths', () => {
  it('says missing for a path that is not there, and for a path below a file', async () => {
    const root = tempDir();
    writeTree(root, { 'a.txt': 'a' });
    expect(await decide(root, 'nope.txt')).toEqual({ kind: 'missing', relPath: 'nope.txt' });
    expect(await decide(root, 'nope/deeper/x.txt')).toEqual({ kind: 'missing', relPath: 'nope' });
    expect((await decide(root, 'a.txt/inside')).kind).toBe('missing');
  });

  it('describes the root itself as a folder', async () => {
    const root = tempDir();
    expect(await decide(root, '')).toMatchObject({ kind: 'dir', relPath: '' });
    expect(await decide(root, '.')).toMatchObject({ kind: 'dir', relPath: '' });
  });

  it('uses the real spelling of a name when the system is case insensitive', async () => {
    const root = tempDir();
    writeTree(root, { 'Docs/Readme.TXT': 'x' });
    const d = await decide(root, 'docs/README.txt', rulesFor(), true);
    expect(d).toMatchObject({ kind: 'file', relPath: 'Docs/Readme.TXT' });
    // A case sensitive system does not guess.
    expect((await decide(root, 'docs/README.txt', rulesFor(), false)).kind).toBe('missing');
  });

  it('matches names that differ only in Unicode normalisation when case insensitive', async () => {
    const root = tempDir();
    writeTree(root, { 'caf\u00e9.txt': 'x' }); // é as one character
    const d = await decide(root, 'cafe\u0301.txt', rulesFor(), true); // e + combining accent
    expect(d).toMatchObject({ kind: 'file', relPath: 'caf\u00e9.txt' });
  });

  it('reads each folder and ignore file once per cache', async () => {
    const root = tempDir();
    writeTree(root, { 'd/a.txt': 'a', 'd/b.txt': 'b', 'd/.gitignore': 'b.txt\n' });
    const cache = new DecisionCache();
    const options = { root, rules: rulesFor(), caseInsensitive: false, cache };
    const results: PathDecision[] = [
      await decidePath(options, 'd/a.txt'),
      await decidePath(options, 'd/b.txt'),
    ];
    expect(results.map((r) => r.kind)).toEqual(['file', 'ignored']);
    expect(cache.listings.size).toBe(2); // the root and d
  });
});
