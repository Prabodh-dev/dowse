import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeProvider } from '../src/embed/fake.js';
import { SqliteStore } from '../src/store/sqlite.js';
import type { IndexModel } from '../src/store/types.js';
import {
  buildVectorCache,
  cachePathFor,
  expectedBytes,
  loadVectorsCached,
  readCache,
} from '../src/vector/cache.js';
import { FlatIndex } from '../src/vector/flat.js';
import { cleanupTempDirs, dowse, tempDir, writeTree } from './helpers.js';

afterEach(cleanupTempDirs);

const MODEL: IndexModel = { modelId: 'm1', dtype: 'q8', dim: 8 };

/** A small deterministic generator, so the vectors are random-looking and the same every run. */
function lcg(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 0x100000000 - 0.5;
  };
}

interface Fixture {
  home: string;
  store: SqliteStore;
  file: string;
  next: () => number;
}

function fixture(): Fixture {
  const home = tempDir('dowse-cache-');
  return {
    home,
    store: new SqliteStore(path.join(home, 'dowse.db')),
    file: cachePathFor(home),
    next: lcg(7),
  };
}

function addFile(f: Fixture, rel: string, count: number, root = '/r'): void {
  const r = f.store.upsertRoot(root);
  f.store.writeFile({
    rootId: r.id,
    relPath: rel,
    absPath: `${root}/${rel}`,
    size: 1,
    mtimeMs: 1,
    hash: `h-${rel}-${f.next()}`,
    chunks: Array.from({ length: count }, (_, i) => ({
      ordinal: i,
      text: `${rel} text ${i}`,
      startLine: i + 1,
      endLine: i + 1,
    })),
  });
}

function embedAll(f: Fixture, model = MODEL): void {
  f.store.useIndexModel(model);
  const chunks = f.store.chunksMissingVectors(100000);
  f.store.writeVectors(
    model,
    chunks.map((c) => ({
      chunkId: c.id,
      vector: Float32Array.from({ length: model.dim }, () => f.next()),
    })),
  );
}

/** A fixture with three files and a built cache. */
async function built(): Promise<Fixture> {
  const f = fixture();
  addFile(f, 'a.txt', 30);
  addFile(f, 'b.txt', 20);
  addFile(f, 'c.txt', 10);
  embedAll(f);
  expect(await buildVectorCache(f.store, MODEL, f.file)).toBe('written');
  return f;
}

const state = (f: Fixture, model = MODEL) => f.store.vectorState(model);

describe('the cache file', () => {
  it('holds the same bytes as SQLite and gives the same search results', async () => {
    const f = await built();
    const fromDb = f.store.loadVectors(MODEL);
    const fromCache = loadVectorsCached(f.store, MODEL, f.file);
    expect(fromCache.ids).toEqual(fromDb.ids);
    expect(fromCache.dimension).toBe(fromDb.dimension);
    expect(
      Buffer.from(fromCache.data.buffer, fromCache.data.byteOffset, fromCache.data.byteLength),
    ).toEqual(Buffer.from(fromDb.data.buffer, fromDb.data.byteOffset, fromDb.data.byteLength));
    const next = lcg(99);
    for (let i = 0; i < 20; i++) {
      const query = Float32Array.from({ length: MODEL.dim }, () => next());
      expect(new FlatIndex(fromCache).search(query, 10)).toEqual(
        new FlatIndex(fromDb).search(query, 10),
      );
    }
    f.store.close();
  });

  it('has a header and ids whose sizes keep the vectors aligned', async () => {
    const f = await built();
    const n = state(f).count;
    expect(n).toBe(60);
    expect(statSync(f.file).size).toBe(expectedBytes(n, MODEL.dim));
    expect(64 % 8).toBe(0);
    expect((64 + 8 * n) % 8).toBe(0);
    f.store.close();
  });

  it('is used when current and does nothing when built again', async () => {
    const f = await built();
    expect(readCache(f.file, state(f)).ok).toBe(true);
    const before = statSync(f.file).mtimeMs;
    expect(await buildVectorCache(f.store, MODEL, f.file)).toBe('current');
    expect(statSync(f.file).mtimeMs).toBe(before);
    f.store.close();
  });
});

describe('a stale cache is never used', () => {
  /** Changes the index in one way, then checks the cache is ignored and the answer is right. */
  async function staleAfter(change: (f: Fixture) => void): Promise<void> {
    const f = await built();
    const old = readFileSync(f.file);
    change(f);
    expect(readCache(f.file, state(f)).ok).toBe(false);
    expect(readFileSync(f.file)).toEqual(old); // reading does not touch the file
    const viaCache = loadVectorsCached(f.store, MODEL, f.file);
    const fromDb = f.store.loadVectors(MODEL);
    expect(viaCache.ids).toEqual(fromDb.ids);
    expect(Array.from(viaCache.data)).toEqual(Array.from(fromDb.data));
    f.store.close();
  }

  it('after writeVectors', () =>
    staleAfter((f) => {
      addFile(f, 'd.txt', 3);
      embedAll(f);
    }));

  it('after writeVectors replaces vectors without changing the count', () =>
    staleAfter((f) => {
      const [first] = f.store.loadVectors(MODEL).ids;
      f.store.writeVectors(MODEL, [
        { chunkId: first!, vector: Float32Array.from({ length: MODEL.dim }, () => 9) },
      ]);
    }));

  it('after a file is indexed again', () =>
    staleAfter((f) => {
      addFile(f, 'a.txt', 30); // same chunks count, new text hash: old chunks and vectors go
      embedAll(f);
    }));

  it('after a file is indexed again and not yet embedded', () =>
    staleAfter((f) => {
      addFile(f, 'a.txt', 5);
    }));

  it('after a file is removed', () =>
    staleAfter((f) => {
      const files = f.store.listFiles(f.store.listRoots()[0]!.id);
      f.store.removeFile(files[0]!.id);
    }));

  it('after a folder is removed', () =>
    staleAfter((f) => {
      f.store.removeRoot(f.store.listRoots()[0]!.id);
    }));

  it('after everything is removed', () =>
    staleAfter((f) => {
      f.store.removeAll();
    }));

  it('after the model changes', async () => {
    const f = await built();
    const other: IndexModel = { modelId: 'm2', dtype: 'q8', dim: 8 };
    f.store.useIndexModel(other);
    embedAll(f, other);
    expect(readCache(f.file, state(f, other)).ok).toBe(false);
    expect(readCache(f.file, state(f, MODEL)).ok).toBe(false); // the old model has no vectors now
    f.store.close();
  });

  it('after the model changes to one with another dimension', async () => {
    const f = await built();
    const wide: IndexModel = { modelId: 'm1', dtype: 'q8', dim: 12 };
    f.store.useIndexModel(wide);
    embedAll(f, wide);
    const result = readCache(f.file, state(f, wide));
    expect(result.ok).toBe(false);
    f.store.close();
  });
});

describe('a damaged cache falls back', () => {
  it('ignores a missing file', () => {
    const f = fixture();
    addFile(f, 'a.txt', 4);
    embedAll(f);
    const lines: string[] = [];
    const block = loadVectorsCached(f.store, MODEL, f.file, (l) => lines.push(l));
    expect(block.ids).toHaveLength(4);
    expect(lines.join('\n')).toMatch(/not used/);
    f.store.close();
  });

  it('ignores a truncated file', async () => {
    const f = await built();
    truncateSync(f.file, statSync(f.file).size - 5);
    expect(readCache(f.file, state(f)).ok).toBe(false);
    expect(loadVectorsCached(f.store, MODEL, f.file).ids).toHaveLength(60);
    f.store.close();
  });

  it('ignores a file with extra bytes at the end', async () => {
    const f = await built();
    appendFileSync(f.file, Buffer.alloc(8));
    expect(readCache(f.file, state(f)).ok).toBe(false);
    f.store.close();
  });

  it('ignores a file with a wrong magic, version, dimension, count, generation, model or dtype', async () => {
    const f = await built();
    const good = readFileSync(f.file);
    const spoil = (edit: (b: Buffer) => void): boolean => {
      const b = Buffer.from(good);
      edit(b);
      writeFileSync(f.file, b);
      return readCache(f.file, state(f)).ok;
    };
    expect(spoil((b) => b.write('XXXXXXX\0', 0, 'latin1'))).toBe(false);
    expect(spoil((b) => b.writeUInt32LE(2, 8))).toBe(false);
    expect(spoil((b) => b.writeUInt32LE(9, 12))).toBe(false);
    expect(spoil((b) => b.writeUInt32LE(61, 16))).toBe(false);
    expect(spoil((b) => b.writeBigUInt64LE(1n, 24))).toBe(false);
    expect(spoil((b) => b.write('zz', 32, 'utf8'))).toBe(false);
    expect(spoil((b) => b.write('f32', 56, 'utf8'))).toBe(false);
    expect(spoil(() => undefined)).toBe(true);
    f.store.close();
  });

  it('ignores an empty file', () => {
    const f = fixture();
    addFile(f, 'a.txt', 4);
    embedAll(f);
    writeFileSync(f.file, '');
    expect(readCache(f.file, state(f)).ok).toBe(false);
    f.store.close();
  });
});

describe('writing', () => {
  it('leaves no temporary file and replaces an older cache', async () => {
    const f = await built();
    addFile(f, 'd.txt', 5);
    embedAll(f);
    expect(await buildVectorCache(f.store, MODEL, f.file)).toBe('written');
    expect(readCache(f.file, state(f)).ok).toBe(true);
    expect(readdirSync(f.home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    f.store.close();
  });

  it('removes old temporary files at the next build and keeps recent ones', async () => {
    const f = fixture();
    addFile(f, 'a.txt', 4);
    embedAll(f);
    const old = `${f.file}.1.tmp`;
    const recent = `${f.file}.2.tmp`;
    writeFileSync(old, 'x');
    writeFileSync(recent, 'x');
    const longAgo = new Date(Date.now() - 3600_000);
    utimesSync(old, longAgo, longAgo);
    await buildVectorCache(f.store, MODEL, f.file);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    f.store.close();
  });

  it('gives up without throwing when the file cannot be put in place, and cleans up', async () => {
    const f = fixture();
    addFile(f, 'a.txt', 4);
    embedAll(f);
    mkdirSync(path.join(f.file, 'inside'), { recursive: true }); // a folder holds the final name
    const lines: string[] = [];
    expect(await buildVectorCache(f.store, MODEL, f.file, (l) => lines.push(l))).toBe('failed');
    expect(readdirSync(f.home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(lines.length).toBeGreaterThan(0);
    f.store.close();
  });

  it('writes nothing when there are no vectors', async () => {
    const f = fixture();
    addFile(f, 'a.txt', 4);
    f.store.useIndexModel(MODEL);
    expect(await buildVectorCache(f.store, MODEL, f.file)).toBe('skipped');
    expect(existsSync(f.file)).toBe(false);
    f.store.close();
  });
});

describe('an indexer and a search on the same database', () => {
  it('always return what SQLite holds, whatever the order of changes and builds', async () => {
    const f = await built();
    const reader = new SqliteStore(path.join(f.home, 'dowse.db'));
    const same = (): void => {
      const viaCache = loadVectorsCached(reader, MODEL, f.file);
      const fromDb = reader.loadVectors(MODEL);
      expect(viaCache.ids).toEqual(fromDb.ids);
      expect(Array.from(viaCache.data)).toEqual(Array.from(fromDb.data));
    };
    same();
    for (let round = 0; round < 6; round++) {
      addFile(f, `n${round}.txt`, 3 + round);
      same(); // chunks without vectors, cache stale
      embedAll(f);
      same(); // vectors written, cache stale
      if (round % 2 === 0) await buildVectorCache(f.store, MODEL, f.file);
      same();
      if (round === 3) f.store.removeFile(f.store.listFiles(f.store.listRoots()[0]!.id)[0]!.id);
      same();
    }
    reader.close();
    f.store.close();
  });
});

describe('the commands', () => {
  const embedders = fakeProvider();
  function setup(): { home: string; tree: string } {
    const home = tempDir('dowse-home-');
    const tree = tempDir('dowse-tree-');
    writeTree(tree, {
      'garden.md': 'tomatoes basil watering morning garden\n',
      'car.md': 'brake pads squeal garage rotors\n',
      'sub/budget.md': 'quarterly spending review invoices forecast\n',
    });
    return { home, tree };
  }
  const search = (home: string, extra: string[], env: Record<string, string> = {}) =>
    dowse(['search', '--mode', 'semantic', '--json', 'garden basil', ...extra], {
      home,
      embedders,
      env,
    });

  it('dowse index writes it, and a search gives the same answer with and without it', async () => {
    const { home, tree } = setup();
    expect((await dowse(['index', tree], { home, embedders })).code).toBe(0);
    expect(existsSync(cachePathFor(home))).toBe(true);
    const withCache = await search(home, []);
    const without = await search(home, [], { DOWSE_VECTOR_CACHE: 'off' });
    expect(withCache.code).toBe(0);
    expect(withCache.stdout).toBe(without.stdout);
    for (const mode of ['semantic', 'hybrid']) {
      const a = await dowse(['search', '--mode', mode, '--json', 'tomatoes'], { home, embedders });
      const b = await dowse(['search', '--mode', mode, '--json', 'tomatoes'], {
        home,
        embedders,
        env: { DOWSE_VECTOR_CACHE: 'off' },
      });
      expect(a.stdout).toBe(b.stdout);
    }
  });

  it('DOWSE_VECTOR_CACHE=off writes nothing', async () => {
    const { home, tree } = setup();
    await dowse(['index', tree], { home, embedders, env: { DOWSE_VECTOR_CACHE: 'off' } });
    expect(existsSync(cachePathFor(home))).toBe(false);
  });

  it('a search never writes the cache, and a scoped search does not read it', async () => {
    const { home, tree } = setup();
    await dowse(['index', tree], { home, embedders, env: { DOWSE_VECTOR_CACHE: 'off' } });
    const res = await search(home, []);
    expect(res.code).toBe(0);
    expect(existsSync(cachePathFor(home))).toBe(false);
    await dowse(['index', tree], { home, embedders });
    const scoped = await search(home, ['--path', path.join(tree, 'sub')], { DOWSE_DEBUG: '1' });
    expect(scoped.stderr).not.toMatch(/vector cache/);
    expect(
      (JSON.parse(scoped.stdout) as { path: string }[]).every((r: { path: string }) =>
        r.path.includes('budget'),
      ),
    ).toBe(true);
  });

  it('is rewritten after a change and shows as stale until then in doctor', async () => {
    const { home, tree } = setup();
    await dowse(['index', tree], { home, embedders });
    const doctor = async () => (await dowse(['doctor', '--json'], { home, embedders })).stdout;
    expect(await doctor()).toMatch(/vector cache file .*current/);
    writeFileSync(path.join(tree, 'new.md'), 'a brand new note about pelicans\n');
    await dowse(['index', tree, '--no-embed'], {
      home,
      embedders,
      env: { DOWSE_VECTOR_CACHE: 'off' },
    });
    expect(await doctor()).toMatch(/stale/);
    const before = readFileSync(cachePathFor(home));
    await doctor();
    expect(readFileSync(cachePathFor(home))).toEqual(before); // doctor changes nothing
    await dowse(['index', tree], { home, embedders });
    expect(await doctor()).toMatch(/current/);
  });

  it('is removed by forget', async () => {
    const { home, tree } = setup();
    await dowse(['index', tree], { home, embedders });
    expect(existsSync(cachePathFor(home))).toBe(true);
    await dowse(['forget', '--all', '--yes'], { home, embedders });
    expect(existsSync(cachePathFor(home))).toBe(false);
  });
});

describe('the keyword path', () => {
  it('does not import the cache module', () => {
    const files = [
      'src/search/semantic.ts',
      'src/search/keyword.ts',
      'src/search/hybrid.ts',
      'src/commands/search.ts',
    ];
    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/^import[^\n]*vector\/cache/m);
    }
  });
});
