import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../src/store/schema.js';
import { SqliteStore, openDatabase, runMigrations } from '../src/store/sqlite.js';
import type { ChunkInput } from '../src/store/types.js';
import { buildFtsQuery } from '../src/search/query.js';
import { cleanupTempDirs, tempDir } from './helpers.js';

afterEach(cleanupTempDirs);

const chunk = (ordinal: number, text: string, startLine = 1, endLine = 1): ChunkInput => ({
  ordinal,
  text,
  startLine,
  endLine,
});

function newStore(): { store: SqliteStore; dbPath: string; dir: string } {
  const dir = tempDir();
  const dbPath = path.join(dir, 'data', 'dowse.db');
  return { store: new SqliteStore(dbPath), dbPath, dir };
}

function addFile(store: SqliteStore, root: string, rel: string, texts: string[]): number {
  const r = store.upsertRoot(root);
  store.writeFile({
    rootId: r.id,
    relPath: rel,
    absPath: path.join(root, rel),
    size: 1,
    mtimeMs: 1,
    hash: `h-${rel}`,
    chunks: texts.map((t, i) => chunk(i, t, i + 1, i + 1)),
  });
  return r.id;
}

const hits = (store: SqliteStore, q: string) =>
  store.search(buildFtsQuery(q) ?? '""', { limit: 50 });

describe('schema migrations', () => {
  it('creates the whole schema in a fresh database', () => {
    const db = openDatabase(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    expect(runMigrations(db)).toBe(MIGRATIONS.length);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','trigger')").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    for (const expected of [
      'roots',
      'files',
      'chunks',
      'chunks_fts',
      'chunks_ai',
      'chunks_ad',
      'chunks_au',
    ]) {
      expect(names).toContain(expected);
    }
    db.close();
  });

  it('upgrades an existing database from version 0 to the current version', () => {
    const dir = tempDir();
    const file = path.join(dir, 'old.db');
    const db = openDatabase(file);
    db.exec('CREATE TABLE unrelated (x)'); // a database that exists but was never versioned
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    runMigrations(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    db.close();
    const again = openDatabase(file);
    expect(runMigrations(again)).toBe(MIGRATIONS.length); // running twice is a no-op
    again.close();
  });

  it('applies several steps in order and only the missing ones', () => {
    const db = openDatabase(':memory:');
    const steps = [
      { version: 1, sql: 'CREATE TABLE a (x)' },
      { version: 2, sql: 'CREATE TABLE b (x)' },
      { version: 3, sql: 'ALTER TABLE a ADD COLUMN y' },
    ];
    db.pragma('user_version = 1');
    db.exec('CREATE TABLE a (x)');
    expect(runMigrations(db, steps)).toBe(3);
    expect(db.pragma('user_version', { simple: true })).toBe(3);
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((r) => r.name);
    expect(tables).toContain('b');
    db.close();
  });

  it('rolls a failed step back and keeps the old version', () => {
    const db = openDatabase(':memory:');
    runMigrations(db, [{ version: 1, sql: 'CREATE TABLE a (x)' }]);
    expect(() =>
      runMigrations(db, [
        { version: 1, sql: 'CREATE TABLE a (x)' },
        { version: 2, sql: 'CREATE TABLE b (x); THIS IS NOT SQL' },
      ]),
    ).toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(1);
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((r) => r.name);
    expect(tables).not.toContain('b');
    db.close();
  });

  it('refuses a database from a newer dowse', () => {
    const db = openDatabase(':memory:');
    db.pragma('user_version = 99');
    expect(() => runMigrations(db)).toThrow(/newer dowse/);
    db.close();
  });
});

describe('SqliteStore', () => {
  it('creates the data folder and database, with owner-only permissions where supported', () => {
    const { store, dbPath } = newStore();
    expect(existsSync(dbPath)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(dbPath)).mode & 0o777).toBe(0o700);
    }
    store.close();
  });

  it('finds chunks with bm25 ranking, line ranges and a snippet', () => {
    const { store } = newStore();
    addFile(store, '/r', 'a.txt', ['alpha beta gamma', 'beta beta beta delta']);
    const found = hits(store, 'beta');
    expect(found).toHaveLength(2);
    expect(found[0]?.startLine).toBe(2); // more occurrences ranks first
    expect(found[0]?.score).toBeGreaterThan(found[1]?.score ?? Infinity);
    expect(found[0]?.snippet).toContain('\u0001beta\u0002');
    expect(found[0]?.relPath).toBe('a.txt');
    store.close();
  });

  it('removes FTS rows when a file is replaced', () => {
    const { store } = newStore();
    const rootId = addFile(store, '/r', 'a.txt', ['oldword here']);
    expect(hits(store, 'oldword')).toHaveLength(1);
    store.writeFile({
      rootId,
      relPath: 'a.txt',
      absPath: '/r/a.txt',
      size: 2,
      mtimeMs: 2,
      hash: 'new',
      chunks: [chunk(0, 'newword here')],
    });
    expect(hits(store, 'oldword')).toHaveLength(0);
    expect(hits(store, 'newword')).toHaveLength(1);
    expect(store.stats().chunks).toBe(1);
    store.close();
  });

  it('removes a file and its FTS rows together', () => {
    const { store } = newStore();
    const rootId = addFile(store, '/r', 'a.txt', ['findme']);
    const file = store.listFiles(rootId)[0];
    store.removeFile(file?.id ?? -1);
    expect(hits(store, 'findme')).toHaveLength(0);
    expect(store.stats()).toMatchObject({ files: 0, chunks: 0 });
    store.close();
  });

  it('removes a root with all its files, chunks and FTS rows, and leaves other roots alone', () => {
    const { store } = newStore();
    const one = addFile(store, '/one', 'a.txt', ['sharedterm one']);
    addFile(store, '/two', 'b.txt', ['sharedterm two']);
    expect(hits(store, 'sharedterm')).toHaveLength(2);
    const removed = store.removeRoot(one);
    expect(removed).toEqual({ files: 1, chunks: 1 });
    const left = hits(store, 'sharedterm');
    expect(left).toHaveLength(1);
    expect(left[0]?.rootPath).toBe('/two');
    expect(store.listRoots().map((r) => r.path)).toEqual(['/two']);
    store.close();
  });

  it('removeAll empties everything', () => {
    const { store } = newStore();
    addFile(store, '/one', 'a.txt', ['x1', 'y1']);
    addFile(store, '/two', 'b.txt', ['x2']);
    expect(store.removeAll()).toEqual({ files: 2, chunks: 3 });
    expect(store.stats()).toMatchObject({ roots: 0, files: 0, chunks: 0 });
    expect(hits(store, 'x1')).toHaveLength(0);
    store.close();
  });

  it('cascades a root delete to chunks and the FTS index even without explicit deletes', () => {
    const { store, dbPath } = newStore();
    const rootId = addFile(store, '/r', 'a.txt', ['cascadeword']);
    store.close();
    const db = openDatabase(dbPath);
    db.prepare('DELETE FROM roots WHERE id = ?').run(rootId);
    expect(db.prepare('SELECT COUNT(*) AS n FROM chunks').get()).toEqual({ n: 0 });
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM chunks_fts WHERE chunks_fts MATCH 'cascadeword'").get(),
    ).toEqual({ n: 0 });
    expect(
      db.prepare("INSERT INTO chunks_fts (chunks_fts) VALUES ('integrity-check')").run(),
    ).toBeDefined();
    db.close();
  });

  it('limits a search to a folder', () => {
    const { store } = newStore();
    addFile(store, path.join(path.sep, 'r', 'one'), 'a.txt', ['needle']);
    addFile(store, path.join(path.sep, 'r', 'onetwo'), 'b.txt', ['needle']);
    const prefix = path.join(path.sep, 'r', 'one') + path.sep;
    const found = store.search('"needle"', { limit: 10, pathPrefix: prefix });
    expect(found.map((h) => h.relPath)).toEqual(['a.txt']);
    store.close();
  });

  it('two connections can read and write the same database', () => {
    const { store: a, dbPath } = newStore();
    const b = new SqliteStore(dbPath);
    addFile(a, '/a', 'one.txt', ['fromfirst']);
    addFile(b, '/b', 'two.txt', ['fromsecond']);
    expect(hits(a, 'fromsecond')).toHaveLength(1);
    expect(hits(b, 'fromfirst')).toHaveLength(1);
    for (let i = 0; i < 50; i++) {
      addFile(i % 2 === 0 ? a : b, '/a', `f${i}.txt`, [`word${i}`]);
    }
    expect(a.stats().files).toBe(52);
    expect(b.stats().files).toBe(52);
    a.close();
    b.close();
    const check = openDatabase(dbPath);
    expect(check.pragma('integrity_check', { simple: true })).toBe('ok');
    check.close();
  });

  it('survives chmod-ing the file read-write again', () => {
    const { store, dbPath } = newStore();
    store.close();
    if (process.platform !== 'win32') chmodSync(dbPath, 0o600);
    const again = new SqliteStore(dbPath);
    expect(again.stats().schemaVersion).toBe(MIGRATIONS.length);
    again.close();
  });
});

describe('looking up files by path', () => {
  it('findFile returns the exact file only', () => {
    const { store } = newStore();
    const rootId = addFile(store, '/r', 'a/b.txt', ['x']);
    expect(store.findFile(rootId, 'a/b.txt')?.relPath).toBe('a/b.txt');
    expect(store.findFile(rootId, 'a')).toBeUndefined();
    expect(store.findFile(rootId, 'a/b.tx')).toBeUndefined();
    store.close();
  });

  it('listFilesUnder returns the path itself and what is below it, nothing else', () => {
    const { store } = newStore();
    let rootId = 0;
    for (const rel of [
      'a',
      'a/b.txt',
      'a/c/d.txt',
      'a0',
      'a0/x.txt',
      'ab/y.txt',
      'a b',
      'a%/z',
      'a_/z',
    ]) {
      rootId = addFile(store, '/r', rel, ['x']);
    }
    const under = (rel: string) =>
      store
        .listFilesUnder(rootId, rel)
        .map((f) => f.relPath)
        .sort();
    expect(under('a')).toEqual(['a', 'a/b.txt', 'a/c/d.txt']);
    expect(under('a/c')).toEqual(['a/c/d.txt']);
    expect(under('a%')).toEqual(['a%/z']); // % and _ are not wildcards
    expect(under('a_')).toEqual(['a_/z']);
    expect(under('missing')).toEqual([]);
    expect(under('')).toHaveLength(9);
    store.close();
  });

  it('keeps the files of different roots apart', () => {
    const { store } = newStore();
    const one = addFile(store, '/one', 'a/x.txt', ['x']);
    const two = addFile(store, '/two', 'a/x.txt', ['x']);
    expect(store.listFilesUnder(one, 'a')).toHaveLength(1);
    expect(store.listFilesUnder(two, 'a')).toHaveLength(1);
    expect(store.listFilesUnder(one, 'a')[0]?.id).not.toBe(store.listFilesUnder(two, 'a')[0]?.id);
    store.close();
  });

  it('searches report the id of the chunk they found', () => {
    const { store } = newStore();
    addFile(store, '/r', 'f.txt', ['alpha', 'bravo']);
    const [hit] = hits(store, 'bravo');
    expect(hit?.chunkId).toBeGreaterThan(0);
    expect(store.chunkHits([hit!.chunkId])[0]?.text).toBe('bravo');
    store.close();
  });
});

describe('migration from version 2 to 3', () => {
  it('keeps a populated version 2 database working and gives its chunks the lines location', () => {
    const dbPath = path.join(tempDir(), 'v2.db');
    const old = openDatabase(dbPath);
    expect(runMigrations(old, MIGRATIONS.slice(0, 2))).toBe(2);
    old.exec(`
      INSERT INTO roots (id, path, added_at) VALUES (1, '/r', 1);
      INSERT INTO files (id, root_id, rel_path, abs_path, size, mtime_ms, hash, indexed_at)
        VALUES (1, 1, 'notes.md', '/r/notes.md', 40, 1, 'h1', 1),
               (2, 1, 'sub/b.txt', '/r/sub/b.txt', 20, 2, 'h2', 1);
      INSERT INTO chunks (id, file_id, ordinal, text, start_line, end_line)
        VALUES (1, 1, 0, 'pelican harbour', 10, 14), (2, 1, 1, 'second chunk', 15, 15),
               (3, 2, 0, 'heron marsh', 1, 3);
      INSERT INTO meta (key, value) VALUES ('chunker', 'lines:45-72-12-560'), ('index_model', '{"modelId":"m","dtype":"q8","dim":2}');
      INSERT INTO vectors (chunk_id, model_id, dtype, dim, vector)
        VALUES (1, 'm', 'q8', 2, x'0000803f00000000');
    `);
    old.close();

    const store = new SqliteStore(dbPath);
    expect(store.stats()).toMatchObject({ schemaVersion: 3, files: 2, chunks: 3, embedded: 1 });
    // The files are known to have been read by the plain text extractor, so nothing is read again.
    expect(store.listFiles(1).map((f) => f.extractor)).toEqual(['plain-text@1', 'plain-text@1']);
    // Old chunks keep their lines, and say so.
    const [hit] = store.search('"pelican"', { limit: 5 });
    expect(hit).toMatchObject({
      startLine: 10,
      endLine: 14,
      location: { kind: 'lines', startLine: 10, endLine: 14 },
    });
    expect(store.getMeta('chunker')).toBe('lines:45-72-12-560');
    // New kinds of chunk can be written next to the old ones, and come back as they were.
    store.writeFile({
      rootId: 1,
      relPath: 'report.pdf',
      absPath: '/r/report.pdf',
      size: 1,
      mtimeMs: 1,
      hash: 'h3',
      extractor: 'documents@1',
      chunks: [
        {
          ordinal: 0,
          text: 'quarterly ferry',
          startLine: 0,
          endLine: 0,
          location: { kind: 'page', page: 3 },
        },
        {
          ordinal: 1,
          text: 'timber and scaffolding',
          startLine: 0,
          endLine: 0,
          location: { kind: 'heading', path: ['Budget', 'Q2'] },
        },
      ],
    });
    expect(store.search('"ferry"', { limit: 5 })[0]?.location).toEqual({ kind: 'page', page: 3 });
    expect(store.search('"scaffolding"', { limit: 5 })[0]?.location).toEqual({
      kind: 'heading',
      path: ['Budget', 'Q2'],
    });
    store.close();
  });

  it('upgrades an empty version 2 database', () => {
    const dbPath = path.join(tempDir(), 'empty-v2.db');
    const old = openDatabase(dbPath);
    runMigrations(old, MIGRATIONS.slice(0, 2));
    old.close();
    const store = new SqliteStore(dbPath);
    expect(store.stats().schemaVersion).toBe(3);
    store.close();
  });
});

describe('opening a file that is not a database', () => {
  it('fails, and leaves nothing open that would stop the file being deleted', () => {
    const dir = tempDir();
    const file = path.join(dir, 'dowse.db');
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, 'this is not a sqlite database, only some text '.repeat(40));
    expect(() => new SqliteStore(file)).toThrow();
    expect(() => openDatabase(file)).toThrow();
    // Windows refuses to delete a file that is still open, so this fails there if a handle leaked.
    rmSync(file);
    expect(existsSync(file)).toBe(false);
  });
});
