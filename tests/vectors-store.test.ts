import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '../src/store/schema.js';
import { SqliteStore, openDatabase, runMigrations } from '../src/store/sqlite.js';
import type { IndexModel } from '../src/store/types.js';
import { cleanupTempDirs, tempDir } from './helpers.js';

afterEach(cleanupTempDirs);

const MODEL: IndexModel = { modelId: 'm1', dtype: 'q8', dim: 3 };
const vec = (...x: number[]) => new Float32Array(x);

function newStore(): { store: SqliteStore; dbPath: string } {
  const dbPath = path.join(tempDir(), 'dowse.db');
  return { store: new SqliteStore(dbPath), dbPath };
}

function addFile(store: SqliteStore, rel: string, texts: string[], root = '/r'): number {
  const r = store.upsertRoot(root);
  store.writeFile({
    rootId: r.id,
    relPath: rel,
    absPath: `${root}/${rel}`,
    size: 1,
    mtimeMs: 1,
    hash: `h-${rel}-${texts.join('|')}`,
    chunks: texts.map((text, i) => ({ ordinal: i, text, startLine: i + 1, endLine: i + 1 })),
  });
  return r.id;
}

/** Writes a vector for every chunk that has none. */
function embedAll(store: SqliteStore): number {
  const chunks = store.chunksMissingVectors(1000);
  store.writeVectors(
    MODEL,
    chunks.map((c, i) => ({ chunkId: c.id, vector: vec(i, 1, 0) })),
  );
  return chunks.length;
}

describe('migration from version 1 to 2', () => {
  it('keeps the data of a version 1 database and adds the vector tables', () => {
    const dbPath = path.join(tempDir(), 'old.db');
    // Build a database exactly as the previous release left it.
    const old = openDatabase(dbPath);
    expect(runMigrations(old, [MIGRATIONS[0]!])).toBe(1);
    old.exec(`
      INSERT INTO roots (id, path, added_at) VALUES (1, '/r', 1);
      INSERT INTO files (id, root_id, rel_path, abs_path, size, mtime_ms, hash, indexed_at)
        VALUES (1, 1, 'a.txt', '/r/a.txt', 5, 1, 'h', 1);
      INSERT INTO chunks (id, file_id, ordinal, text, start_line, end_line)
        VALUES (1, 1, 0, 'pelican harbour', 1, 1), (2, 1, 1, 'second chunk', 2, 2);
    `);
    old.close();

    const store = new SqliteStore(dbPath);
    const stats = store.stats();
    expect(stats.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(stats.chunks).toBe(2);
    expect(stats.embedded).toBe(0);
    expect(stats.missing).toBe(2);
    expect(stats.indexModel).toBeNull();
    // Keyword search still works on the old data.
    expect(store.search('"pelican"', { limit: 5 })).toHaveLength(1);
    // And the old chunks can now be embedded.
    store.useIndexModel(MODEL);
    expect(embedAll(store)).toBe(2);
    expect(store.stats().embedded).toBe(2);
    store.close();
  });
});

describe('vectors', () => {
  it('round-trips vectors and reports what is missing', () => {
    const { store } = newStore();
    addFile(store, 'a.txt', ['one', 'two', 'three']);
    store.useIndexModel(MODEL);
    const first = store.chunksMissingVectors(2);
    expect(first).toHaveLength(2);
    store.writeVectors(MODEL, [
      { chunkId: first[0]!.id, vector: vec(0.5, -0.25, 1) },
      { chunkId: first[1]!.id, vector: vec(1, 2, 3) },
    ]);
    expect(store.stats()).toMatchObject({ embedded: 2, missing: 1 });
    expect(store.chunksMissingVectors(10)).toHaveLength(1);
    const block = store.loadVectors(MODEL);
    expect(block.ids).toEqual([first[0]!.id, first[1]!.id]);
    expect(Array.from(block.data)).toEqual([0.5, -0.25, 1, 1, 2, 3]);
    store.close();
  });

  it('writes a group of vectors in one transaction or not at all', () => {
    const { store } = newStore();
    addFile(store, 'a.txt', ['one', 'two']);
    store.useIndexModel(MODEL);
    const [a, b] = store.chunksMissingVectors(10);
    expect(() =>
      store.writeVectors(MODEL, [
        { chunkId: a!.id, vector: vec(1, 0, 0) },
        { chunkId: b!.id, vector: vec(1, 0) }, // wrong dimension
      ]),
    ).toThrow(/2 dimensions .* 3/);
    expect(store.stats().embedded).toBe(0);
    store.close();
  });

  it('removes vectors with their chunk, file and folder', () => {
    const { store } = newStore();
    const rootId = addFile(store, 'a.txt', ['one']);
    addFile(store, 'b.txt', ['two', 'three']);
    store.useIndexModel(MODEL);
    embedAll(store);
    expect(store.stats().embedded).toBe(3);

    // Replacing a file's chunks drops their vectors; the new chunks are missing one.
    addFile(store, 'b.txt', ['two changed']);
    expect(store.stats()).toMatchObject({ chunks: 2, embedded: 1, missing: 1 });

    const fileB = store.listFiles(rootId).find((f) => f.relPath === 'b.txt')!;
    store.removeFile(fileB.id);
    expect(store.stats()).toMatchObject({ chunks: 1, embedded: 1 });

    store.removeRoot(rootId);
    expect(store.stats()).toMatchObject({ chunks: 0, embedded: 0 });
    store.close();
  });

  it('removeAll forgets the model too', () => {
    const { store } = newStore();
    addFile(store, 'a.txt', ['one']);
    store.useIndexModel(MODEL);
    embedAll(store);
    store.removeAll();
    expect(store.stats()).toMatchObject({ embedded: 0, indexModel: null });
    store.close();
  });

  it('never mixes models: switching clears the old vectors', () => {
    const { store } = newStore();
    addFile(store, 'a.txt', ['one', 'two']);
    expect(store.useIndexModel(MODEL)).toBe(0);
    embedAll(store);
    expect(store.useIndexModel(MODEL)).toBe(0); // same model: nothing happens
    expect(store.stats().embedded).toBe(2);

    const other: IndexModel = { modelId: 'm2', dtype: 'q8', dim: 3 };
    expect(store.useIndexModel(other)).toBe(2);
    expect(store.stats()).toMatchObject({ embedded: 0, missing: 2 });
    expect(store.getIndexModel()).toEqual(other);
    // The old model can no longer write into the index.
    const [c] = store.chunksMissingVectors(1);
    expect(() => store.writeVectors(MODEL, [{ chunkId: c!.id, vector: vec(1, 0, 0) }])).toThrow(
      /different model/,
    );
    store.close();
  });

  it('refuses stored vectors of the wrong dimension', () => {
    const { store, dbPath } = newStore();
    addFile(store, 'a.txt', ['one']);
    store.useIndexModel(MODEL);
    embedAll(store);
    store.close();
    // Corrupt the row the way a model change in a hand-edited database would.
    const db = openDatabase(dbPath);
    db.prepare('UPDATE vectors SET dim = 5').run();
    db.close();
    const again = new SqliteStore(dbPath);
    expect(() => again.loadVectors(MODEL)).toThrow(/5 dimensions/);
    again.close();
  });

  it('can limit the vectors to a folder', () => {
    const { store } = newStore();
    addFile(store, 'a.txt', ['one'], '/r1');
    addFile(store, 'b.txt', ['two'], '/r2');
    store.useIndexModel(MODEL);
    embedAll(store);
    expect(store.loadVectors(MODEL).ids).toHaveLength(2);
    expect(store.loadVectors(MODEL, '/r1/').ids).toHaveLength(1);
    expect(store.loadVectors(MODEL, '/nowhere/').ids).toHaveLength(0);
    store.close();
  });

  it('returns chunk details in the order asked for', () => {
    const { store } = newStore();
    addFile(store, 'a.txt', ['alpha', 'beta']);
    const ids = store.chunksMissingVectors(10).map((c) => c.id);
    const hits = store.chunkHits([ids[1]!, 99999, ids[0]!]);
    expect(hits.map((h) => h.text)).toEqual(['beta', 'alpha']);
    expect(hits[0]).toMatchObject({ relPath: 'a.txt', startLine: 2, rootPath: '/r' });
    store.close();
  });
});
