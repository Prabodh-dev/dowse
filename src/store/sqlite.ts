// The only file in dowse that imports better-sqlite3.
import Database from 'better-sqlite3';
import { chmodSync, closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import path from 'node:path';
import { CliError } from '../errors.js';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from './schema.js';
import type {
  FileRecord,
  FileWrite,
  RemovedCounts,
  RootRecord,
  SearchHit,
  SearchOptions,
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
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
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
    const rows = this.db
      .prepare('SELECT id, rel_path, size, mtime_ms, hash FROM files WHERE root_id = ?')
      .all(rootId) as {
      id: number;
      rel_path: string;
      size: number;
      mtime_ms: number;
      hash: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      relPath: r.rel_path,
      size: r.size,
      mtimeMs: r.mtime_ms,
      hash: r.hash,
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
          'UPDATE files SET abs_path = ?, size = ?, mtime_ms = ?, hash = ?, indexed_at = ? WHERE id = ?',
        ).run(file.absPath, file.size, file.mtimeMs, file.hash, Date.now(), fileId);
      } else {
        const info = db
          .prepare(
            'INSERT INTO files (root_id, rel_path, abs_path, size, mtime_ms, hash, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            file.rootId,
            file.relPath,
            file.absPath,
            file.size,
            file.mtimeMs,
            file.hash,
            Date.now(),
          );
        fileId = Number(info.lastInsertRowid);
      }
      const insert = db.prepare(
        'INSERT INTO chunks (file_id, ordinal, text, start_line, end_line) VALUES (?, ?, ?, ?, ?)',
      );
      for (const c of file.chunks) {
        insert.run(fileId, c.ordinal, c.text, c.startLine, c.endLine);
      }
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
      return { files, chunks };
    })();
  }

  removeAll(): RemovedCounts {
    return this.db.transaction(() => {
      const files = this.count('SELECT COUNT(*) AS n FROM files');
      const chunks = this.count('SELECT COUNT(*) AS n FROM chunks');
      this.db.prepare('DELETE FROM chunks').run();
      this.db.prepare('DELETE FROM files').run();
      this.db.prepare('DELETE FROM roots').run();
      return { files, chunks };
    })();
  }

  search(ftsQuery: string, options: SearchOptions): SearchHit[] {
    const prefix = options.pathPrefix;
    const scope = prefix === undefined ? '' : 'AND substr(f.abs_path, 1, ?) = ?';
    const sql = `
      SELECT r.path AS root_path, f.rel_path, f.abs_path, c.start_line, c.end_line,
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
      root_path: string;
      rel_path: string;
      abs_path: string;
      start_line: number;
      end_line: number;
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
      rootPath: r.root_path,
      relPath: r.rel_path,
      absPath: r.abs_path,
      startLine: r.start_line,
      endLine: r.end_line,
      // bm25() is negative and lower means better. Flip it so a bigger score is better.
      score: -r.rank,
      snippet: r.snippet,
    }));
  }

  stats(): StoreStats {
    const last = this.db.prepare('SELECT MAX(last_indexed_at) AS t FROM roots').get() as {
      t: number | null;
    };
    return {
      schemaVersion: this.db.pragma('user_version', { simple: true }) as number,
      roots: this.count('SELECT COUNT(*) AS n FROM roots'),
      files: this.count('SELECT COUNT(*) AS n FROM files'),
      chunks: this.count('SELECT COUNT(*) AS n FROM chunks'),
      lastIndexedAt: last.t,
      dbBytes: this.diskBytes(),
    };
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
