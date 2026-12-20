import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_IGNORES, createDefaultFilter } from '../src/crawl/defaults.js';
import { walk, type WalkEvent } from '../src/crawl/walk.js';
import { cleanupTempDirs, tempDir, writeTree } from './helpers.js';

afterEach(cleanupTempDirs);

async function collect(root: string, maxFileSize = 1024 * 1024): Promise<WalkEvent[]> {
  const events: WalkEvent[] = [];
  for await (const e of walk({ root, maxFileSize })) events.push(e);
  return events;
}

const files = (events: WalkEvent[]): string[] =>
  events.flatMap((e) => (e.kind === 'file' ? [e.relPath] : []));

describe('default ignores', () => {
  const ignored = createDefaultFilter();

  it.each([
    '.git',
    '.git/config',
    'node_modules/pkg/index.js',
    'a/b/node_modules/x.js',
    'dist/out.js',
    'build/app.js',
    '.venv/lib/x.py',
    '__pycache__/m.pyc',
    '.env',
    '.env.local',
    '.env.production',
    'sub/.env',
    'server.pem',
    'a/private.key',
    'cert.p12',
    'cert.pfx',
    'id_rsa',
    'id_rsa.pub',
    'id_ed25519',
    'id_ed25519.pub',
    '.ssh/config',
    '.aws/credentials',
    '.npmrc',
    'credentials',
    'credentials.json',
    'vault.kdbx',
    '.netrc',
    '.ENV',
    'ID_RSA',
  ])('ignores %s', (p) => {
    expect(ignored(p, false)).toBe(true);
  });

  it.each([
    'README.md',
    'src/app.ts',
    'docs/environment.md',
    'env.txt',
    'keyboard.md',
    'notes/pem.txt',
  ])('does not ignore %s', (p) => {
    expect(ignored(p, false)).toBe(false);
  });

  it('lists every secret pattern from the documentation', () => {
    for (const pattern of [
      '.env',
      '.env.*',
      '*.pem',
      '*.key',
      '*.p12',
      '*.pfx',
      'id_rsa*',
      'id_ed25519*',
      '.ssh',
      '.aws',
      '.npmrc',
      'credentials*',
      '*.kdbx',
      '.netrc',
    ]) {
      expect(DEFAULT_IGNORES).toContain(pattern);
    }
  });
});

describe('walk', () => {
  it('finds ordinary files and applies the default ignores', async () => {
    const root = tempDir();
    writeTree(root, {
      'a.txt': 'a',
      'docs/b.md': 'b',
      'node_modules/pkg/c.js': 'c',
      '.env': 'FAKE_VALUE=1',
      '.git/HEAD': 'ref',
      'keys/server.pem': 'fake',
    });
    expect(files(await collect(root))).toEqual(['a.txt', 'docs/b.md']);
  });

  it('respects .gitignore, nested .gitignore files and .dowseignore', async () => {
    const root = tempDir();
    writeTree(root, {
      '.gitignore': '*.log\nsecret-dir/\n',
      'keep.txt': 'k',
      'run.log': 'x',
      'secret-dir/a.txt': 'x',
      'sub/.gitignore': 'local.txt\n!run.log\n',
      'sub/local.txt': 'x',
      'sub/other.txt': 'o',
      'sub/run.log': 'unignored again by the nested file',
      '.dowseignore': 'private/\n*.tmp\n',
      'private/n.txt': 'x',
      'scratch.tmp': 'x',
    });
    expect(files(await collect(root))).toEqual([
      '.dowseignore',
      '.gitignore',
      'keep.txt',
      'sub/.gitignore',
      'sub/other.txt',
      'sub/run.log',
    ]);
  });

  it('cannot be forced to index secrets with a negation pattern', async () => {
    const root = tempDir();
    writeTree(root, {
      '.dowseignore': '!.env\n!*.pem\n',
      '.env': 'FAKE=1',
      'a.pem': 'fake',
      'ok.txt': 'ok',
    });
    expect(files(await collect(root))).toEqual(['.dowseignore', 'ok.txt']);
  });

  it('skips files over the size cap and reports them', async () => {
    const root = tempDir();
    writeTree(root, { 'small.txt': 'x', 'big.txt': 'x'.repeat(100) });
    const events = await collect(root, 50);
    expect(files(events)).toEqual(['small.txt']);
    expect(events.some((e) => e.kind === 'skip' && e.reason === 'tooLarge')).toBe(true);
  });

  it('does not follow symlinks, including ones that point outside the root', async (ctx) => {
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
      symlinkSync(root, path.join(root, 'loop'), 'dir');
    } catch {
      // Windows without the symlink privilege cannot create these links.
      ctx.skip();
    }
    const events = await collect(root);
    expect(files(events)).toEqual(['real.txt']);
    const skipped = events.filter((e) => e.kind === 'skip' && e.reason === 'symlink');
    expect(skipped).toHaveLength(3);
  });

  it('walks in a stable order', async () => {
    const root = tempDir();
    writeTree(root, { 'b.txt': '1', 'a.txt': '2', 'c/z.txt': '3', 'c/y.txt': '4' });
    expect(files(await collect(root))).toEqual(['a.txt', 'b.txt', 'c/y.txt', 'c/z.txt']);
  });
});
