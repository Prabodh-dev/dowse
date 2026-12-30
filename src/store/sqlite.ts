// The only file in dowse that imports better-sqlite3.
import Database from 'better-sqlite3';
import { chmodSync, closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import path from 'node:path';
import { CliError } from '../errors.js';
import type { VectorBlock } from '../vector/types.js';
import type { Location } from '../extract/types.js';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from './schema.js';
import type {
  ChunkHit,
  ChunkText,
  FileRecord,
  IndexModel,
  VectorRow,
  FileWrite,
  RemovedCounts,
  RootRecord,
  SearchHit,
  SearchOptions,
  VectorState,
  Store,
  StoreStats,
} from './types.js';

export type Db = Database.Database;

/** Creates the data folder and database file with owner-only permissions where supported. */
function prepareFiles(dbPath: string): void {
  const dir = path.dirname(dbPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Creating the file ourselves first means it never exists with looser permissions.
  closeSync(openSync(dbPath, 'a', 0o600));
  if (process.platform !== 'win32') {
    try {
      chmodSync(dbPath, 0o600);
    } catch {
      // A read-only or foreign file system. Not fatal.
    }
  }
}

export function openDatabase(dbPath: string): Db {
  if (dbPath !== ':memory:') prepareFiles(dbPath);
  const db = new Database(dbPath, { timeout: 5000 });
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
  } catch (error) {
    // A file that is not a database fails on the first pragma. Windows cannot delete a file
    // that is still open, so the handle is closed before the error goes on.
    db.close();
    throw error;
  }
  return db;
}

/** Upgrades the database to the newest schema. Returns the version it ended at. */
export function runMigrations(db: Db, migrations: readonly Migration[] = MIGRATIONS): number {
  const latest = migrations[migrations.length - 1]?.version ?? 0;
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > latest) {
    throw new CliError(
      `the database was written by a newer dowse (schema ${current}, this dowse knows ${latest}). ` +
        'Please upgrade dowse.',
    );
  }
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
  return latest;
}

interface LocationColumns {
  start_line: number;
  end_line: number;
  loc_kind: string;
  loc_page: number | null;
  loc_heading: string | null;
}

/** The location a chunk row stores. Rows from before schema 3 are 'lines'. */
function rowLocation(r: LocationColumns): Location {
  if (r.loc_kind === 'page' && r.loc_page !== null) return { kind: 'page', page: r.loc_page };
  if (r.loc_kind === 'heading') {
    let path: string[] = [];
    try {
      const parsed: unknown = JSON.parse(r.loc_heading ?? '[]');
      if (Array.isArray(parsed)) path = parsed.filter((p): p is string => typeof p === 'string');
    } catch {
      // A damaged value is shown as a document without a heading.
    }
    return { kind: 'heading', path };
  }
  return { kind: 'lines', startLine: r.start_line, endLine: r.end_line };
}

interface RootRow {
  id: number;
  path: string;
  added_at: number;
  last_indexed_at: number | null;
}

const toRoot = (r: RootRow): RootRecord => ({
  id: r.id,
  path: r.path,
  addedAt: r.added_at,
  lastIndexedAt: r.last_indexed_at,
});

export class SqliteStore implements Store {
  readonly path: string;
  private readonly db: Db;

  constructor(dbPath: string) {
    this.path = dbPath;
    this.db = openDatabase(dbPath);
    try {
      // Another process may be migrating at the same moment; the transaction is short and
      // the busy timeout covers the wait.
      runMigrations(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  upsertRoot(rootPath: string): RootRecord {
    this.db
      .prepare('INSERT INTO roots (path, added_at) VALUES (?, ?) ON CONFLICT (path) DO NOTHING')
      .run(rootPath, Date.now());
    const row = this.db.prepare('SELECT * FROM roots WHERE path = ?').get(rootPath) as RootRow;
    return toRoot(row);
  }

  findRoot(rootPath: string): RootRecord | undefined {
    const row = this.db.prepare('SELECT * FROM roots WHERE path = ?').get(rootPath) as
      RootRow | undefined;
    return row ? toRoot(row) : undefined;
  }

  listRoots(): RootRecord[] {
    return (this.db.prepare('SELECT * FROM roots ORDER BY path').all() as RootRow[]).map(toRoot);
  }

  markRootIndexed(rootId: number, at: number): void {
    this.db.prepare('UPDATE roots SET last_indexed_at = ? WHERE id = ?').run(at, rootId);
  }

  listFiles(rootId: number): FileRecord[] {
    return this.fileRows(
      'SELECT id, rel_path, size, mtime_ms, hash, extractor FROM files WHERE root_id = ?',
      rootId,
    );
  }

  findFile(rootId: number, relPath: string): FileRecord | undefined {
    return this.fileRows(
      'SELECT id, rel_path, size, mtime_ms, hash, extractor FROM files WHERE root_id = ? AND rel_path = ?',
      rootId,
      relPath,
    )[0];
  }

  listFilesUnder(rootId: number, relPath: string): FileRecord[] {
    if (relPath === '') return this.listFiles(rootId);
    // A range over the (root_id, rel_path) index instead of LIKE: % and _ in a file name mean
    // nothing special, and one folder does not read every row. "/" is followed by "0" in ASCII,
    // so "a/" up to (not including) "a0" is exactly the paths below "a".
    return this.fileRows(
      `SELECT id, rel_path, size, mtime_ms, hash, extractor FROM files
       WHERE root_id = ? AND (rel_path = ? OR (rel_path >= ? AND rel_path < ?))`,
      rootId,
      relPath,
      `${relPath}/`,
      `${relPath}0`,
    );
  }

  private fileRows(sql: string, ...params: (string | number)[]): FileRecord[] {
    const rows = this.db.prepare(sql).all(...params) as {
      id: number;
      rel_path: string;
      size: number;
      mtime_ms: number;
      hash: string;
      extractor: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      relPath: r.rel_path,
      size: r.size,
      mtimeMs: r.mtime_ms,
      hash: r.hash,
      extractor: r.extractor,
    }));
  }

  writeFile(file: FileWrite): void {
    const db = this.db;
    db.transaction(() => {
      const existing = db
        .prepare('SELECT id FROM files WHERE root_id = ? AND rel_path = ?')
        .get(file.rootId, file.relPath) as { id: number } | undefined;
      let fileId: number;
      if (existing) {
        fileId = existing.id;
        db.prepare('DELETE FROM chunks WHERE file_id = ?').run(fileId);
        db.prepare(
          'UPDATE files SET abs_path = ?, size = ?, mtime_ms = ?, hash = ?, extractor = ?, indexed_at = ? WHERE id = ?',
        ).run(
          file.absPath,
          file.size,
          file.mtimeMs,
          file.hash,
          file.extractor ?? 'plain-text@1',
          Date.now(),
          fileId,
        );
      } else {
        const info = db
          .prepare(
            'INSERT INTO files (root_id, rel_path, abs_path, size, mtime_ms, hash, extractor, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            file.rootId,
            file.relPath,
            file.absPath,
            file.size,
            file.mtimeMs,
            file.hash,
            file.extractor ?? 'plain-text@1',
            Date.now(),
          );
        fileId = Number(info.lastInsertRowid);
      }
      const insert = db.prepare(
        'INSERT INTO chunks (file_id, ordinal, text, start_line, end_line, loc_kind, loc_page, loc_heading) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const c of file.chunks) {
        const where = c.location;
        insert.run(
          fileId,
          c.ordinal,
          c.text,
          c.startLine,
          c.endLine,
          where?.kind ?? 'lines',
          where?.kind === 'page' ? where.page : null,
          where?.kind === 'heading' ? JSON.stringify(where.path) : null,
        );
      }
      // Old chunks may have gone, and their vectors with them; new chunks have none yet.
      this.bumpVectorGeneration();
    })();
  }

  touchFile(fileId: number, size: number, mtimeMs: number): void {
    this.db
      .prepare('UPDATE files SET size = ?, mtime_ms = ? WHERE id = ?')
      .run(size, mtimeMs, fileId);
  }

  removeFile(fileId: number): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chunks WHERE file_id = ?').run(fileId);
      this.db.prepare('DELETE FROM files WHERE id = ?').run(fileId);
      this.bumpVectorGeneration();
    })();
  }

  removeRoot(rootId: number): RemovedCounts {
    return this.db.transaction(() => {
      const files = this.count('SELECT COUNT(*) AS n FROM files WHERE root_id = ?', rootId);
      const chunks = this.count(
        'SELECT COUNT(*) AS n FROM chunks WHERE file_id IN (SELECT id FROM files WHERE root_id = ?)',
        rootId,
      );
      this.db
        .prepare('DELETE FROM chunks WHERE file_id IN (SELECT id FROM files WHERE root_id = ?)')
        .run(rootId);
      this.db.prepare('DELETE FROM files WHERE root_id = ?').run(rootId);
      this.db.prepare('DELETE FROM roots WHERE id = ?').run(rootId);
      this.bumpVectorGeneration();
      return { files, chunks };
    })();
  }

  removeAll(): RemovedCounts {
    return this.db.transaction(() => {
      const files = this.count('SELECT COUNT(*) AS n FROM files');
      const chunks = this.count('SELECT COUNT(*) AS n FROM chunks');
      this.db.prepare('DELETE FROM vectors').run();
      this.db.prepare('DELETE FROM chunks').run();
      this.db.prepare('DELETE FROM files').run();
      this.db.prepare('DELETE FROM roots').run();
      this.db.prepare("DELETE FROM meta WHERE key = 'index_model'").run();
      this.bumpVectorGeneration();
      return { files, chunks };
    })();
  }

  search(ftsQuery: string, options: SearchOptions): SearchHit[] {
    const prefix = options.pathPrefix;
    const scope = prefix === undefined ? '' : 'AND substr(f.abs_path, 1, ?) = ?';
    const sql = `
      SELECT c.id AS chunk_id, r.path AS root_path, f.rel_path, f.abs_path, c.start_line, c.end_line, c.loc_kind, c.loc_page, c.loc_heading,
             bm25(chunks_fts) AS rank,
             snippet(chunks_fts, 0, char(1), char(2), '…', 16) AS snippet
      FROM chunks_fts
      JOIN chunks c ON c.id = chunks_fts.rowid
      JOIN files f ON f.id = c.file_id
      JOIN roots r ON r.id = f.root_id
      WHERE chunks_fts MATCH ? ${scope}
      ORDER BY rank, f.abs_path, c.ordinal
      LIMIT ?`;
    const params: (string | number)[] = [ftsQuery];
    if (prefix !== undefined) params.push(prefix.length, prefix);
    params.push(options.limit);
    let rows: {
      chunk_id: number;
      root_path: string;
      rel_path: string;
      abs_path: string;
      start_line: number;
      end_line: number;
      loc_kind: string;
      loc_page: number | null;
      loc_heading: string | null;
      rank: number;
      snippet: string;
    }[];
    try {
      rows = this.db.prepare(sql).all(...params) as typeof rows;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new CliError(`the search could not be run (${message})`);
    }
    return rows.map((r) => ({
      chunkId: r.chunk_id,
      rootPath: r.root_path,
      relPath: r.rel_path,
      absPath: r.abs_path,
      startLine: r.start_line,
      endLine: r.end_line,
      location: rowLocation(r),
      // bm25() is negative and lower means better. Flip it so a bigger score is better.
      score: -r.rank,
      snippet: r.snippet,
    }));
  }

  stats(): StoreStats {
    const last = this.db.prepare('SELECT MAX(last_indexed_at) AS t FROM roots').get() as {
      t: number | null;
    };
    const embedded = this.count('SELECT COUNT(*) AS n FROM vectors');
    const chunks = this.count('SELECT COUNT(*) AS n FROM chunks');
    return {
      schemaVersion: this.db.pragma('user_version', { simple: true }) as number,
      embedded,
      missing: chunks - embedded,
      indexModel: this.getIndexModel(),
      roots: this.count('SELECT COUNT(*) AS n FROM roots'),
      files: this.count('SELECT COUNT(*) AS n FROM files'),
      chunks,
      lastIndexedAt: last.t,
      dbBytes: this.diskBytes(),
    };
  }

  quickCheck(): string {
    const rows = this.db.pragma('quick_check(1)') as { quick_check: string }[];
    return rows[0]?.quick_check ?? 'no answer';
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  getIndexModel(): IndexModel | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'index_model'").get() as
      { value: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.value) as IndexModel;
  }

  useIndexModel(model: IndexModel): number {
    return this.db.transaction(() => {
      const current = this.getIndexModel();
      if (
        current &&
        current.modelId === model.modelId &&
        current.dtype === model.dtype &&
        current.dim === model.dim
      ) {
        return 0;
      }
      const cleared = this.count('SELECT COUNT(*) AS n FROM vectors');
      this.db.prepare('DELETE FROM vectors').run();
      this.bumpVectorGeneration();
      this.db
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('index_model', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .run(JSON.stringify(model));
      return cleared;
    })();
  }

  chunksMissingVectors(limit: number): ChunkText[] {
    return this.db
      .prepare(
        `SELECT c.id, c.text FROM chunks c
         LEFT JOIN vectors v ON v.chunk_id = c.id
         WHERE v.chunk_id IS NULL ORDER BY c.id LIMIT ?`,
      )
      .all(limit) as ChunkText[];
  }

  writeVectors(model: IndexModel, rows: readonly VectorRow[]): void {
    this.db.transaction(() => {
      const current = this.getIndexModel();
      if (!current || current.modelId !== model.modelId || current.dtype !== model.dtype) {
        throw new CliError('the index uses a different model; vectors were not stored');
      }
      const insert = this.db.prepare(
        'INSERT OR REPLACE INTO vectors (chunk_id, model_id, dtype, dim, vector) VALUES (?, ?, ?, ?, ?)',
      );
      for (const row of rows) {
        if (row.vector.length !== model.dim) {
          throw new CliError(
            `a vector has ${row.vector.length} dimensions but the model has ${model.dim}`,
          );
        }
        const bytes = Buffer.from(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength);
        insert.run(row.chunkId, model.modelId, model.dtype, model.dim, bytes);
      }
      this.bumpVectorGeneration();
    })();
  }

  /**
   * Counts every change that can change which vectors exist or what they are. It is increased
   * inside the transaction of that change, so the vector cache file can be checked against it.
   */
  private bumpVectorGeneration(): void {
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('vector_generation', '1') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)",
      )
      .run();
  }

  private readVectorState(model: IndexModel): VectorState {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'vector_generation'").get() as
      { value: string } | undefined;
    const count = (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM vectors WHERE model_id = ? AND dtype = ?')
        .get(model.modelId, model.dtype) as { n: number }
    ).n;
    return { generation: Number(row?.value ?? 0), count, model };
  }

  vectorState(model: IndexModel): VectorState {
    return this.db.transaction(() => this.readVectorState(model))();
  }

  loadVectorsWith(
    model: IndexModel,
    fromCache: (state: VectorState) => VectorBlock | undefined,
  ): VectorBlock {
    // One read transaction: the state the cache is checked against and the rows read when it is
    // not usable come from the same moment.
    return this.db.transaction(
      () => fromCache(this.readVectorState(model)) ?? this.readVectors(model),
    )();
  }

  vectorSnapshot(model: IndexModel): { state: VectorState; block: VectorBlock } {
    return this.db.transaction(() => ({
      state: this.readVectorState(model),
      block: this.readVectors(model),
    }))();
  }

  loadVectors(model: IndexModel, pathPrefix?: string): VectorBlock {
    // One read transaction: the count and the rows must come from the same moment, even while
    // another process (the watcher) is writing.
    return this.db.transaction(() => this.readVectors(model, pathPrefix))();
  }

  private readVectors(model: IndexModel, pathPrefix?: string): VectorBlock {
    const scope = pathPrefix === undefined ? '' : 'AND substr(f.abs_path, 1, ?) = ?';
    const join =
      pathPrefix === undefined
        ? ''
        : 'JOIN chunks c ON c.id = v.chunk_id JOIN files f ON f.id = c.file_id';
    const params: (string | number)[] = [model.modelId, model.dtype];
    if (pathPrefix !== undefined) params.push(pathPrefix.length, pathPrefix);
    const where = `WHERE v.model_id = ? AND v.dtype = ? ${scope}`;
    const total = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM vectors v ${join} ${where}`).get(...params) as {
        n: number;
      }
    ).n;
    const dim = model.dim;
    const data = new Float32Array(total * dim);
    const bytes = new Uint8Array(data.buffer);
    const ids: number[] = [];
    const rows = this.db
      .prepare(
        `SELECT v.chunk_id, v.dim, v.vector FROM vectors v ${join} ${where} ORDER BY v.chunk_id`,
      )
      .raw()
      .iterate(...params) as IterableIterator<[number, number, Buffer]>;
    for (const [chunkId, rowDim, blob] of rows) {
      if (rowDim !== dim || blob.length !== dim * 4) {
        throw new CliError(
          `the index holds a vector of ${rowDim} dimensions but ${model.modelId} has ${dim}. ` +
            'Run dowse index to rebuild the vectors.',
        );
      }
      blob.copy(bytes, ids.length * dim * 4);
      ids.push(chunkId);
    }
    return { ids, data, dimension: dim };
  }

  chunkHits(chunkIds: readonly number[]): ChunkHit[] {
    if (chunkIds.length === 0) return [];
    const marks = chunkIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT c.id, r.path AS root_path, f.rel_path, f.abs_path, c.start_line, c.end_line, c.loc_kind, c.loc_page, c.loc_heading, c.text
         FROM chunks c JOIN files f ON f.id = c.file_id JOIN roots r ON r.id = f.root_id
         WHERE c.id IN (${marks})`,
      )
      .all(...chunkIds) as {
      id: number;
      root_path: string;
      rel_path: string;
      abs_path: string;
      start_line: number;
      end_line: number;
      loc_kind: string;
      loc_page: number | null;
      loc_heading: string | null;
      text: string;
    }[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const hits: ChunkHit[] = [];
    for (const id of chunkIds) {
      const r = byId.get(id);
      if (!r) continue;
      hits.push({
        chunkId: id,
        rootPath: r.root_path,
        relPath: r.rel_path,
        absPath: r.abs_path,
        startLine: r.start_line,
        endLine: r.end_line,
        location: rowLocation(r),
        text: r.text,
      });
    }
    return hits;
  }

  close(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Another process may hold the database; the checkpoint is only housekeeping.
    }
    this.db.close();
  }

  private count(sql: string, ...params: number[]): number {
    return (this.db.prepare(sql).get(...params) as { n: number }).n;
  }

  private diskBytes(): number {
    let total = 0;
    for (const suffix of ['', '-wal']) {
      try {
        total += statSync(this.path + suffix).size;
      } catch {
        // The WAL file may not exist.
      }
    }
    return total;
  }
}

export { LATEST_SCHEMA_VERSION };
