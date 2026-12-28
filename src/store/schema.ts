/**
 * Schema, versioned with PRAGMA user_version. Each entry upgrades the database by one version.
 *
 * Full-text index: an external-content FTS5 table over chunks.text, kept in sync by triggers,
 * so deleting a chunk (directly or through a cascade) removes its FTS row in the same transaction.
 *
 * Tokenizer: unicode61 with remove_diacritics 2. It splits on anything that is not a letter or
 * digit (so snake_case and file-names split into words), folds case, and folds accents in a
 * way that also works for characters outside Latin-1. There is no stemming: searching
 * "configure" does not find "configuration"; use a trailing * (conf*) for prefix matches.
 */
export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE roots (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  added_at INTEGER NOT NULL,
  last_indexed_at INTEGER
);

CREATE TABLE files (
  id INTEGER PRIMARY KEY,
  root_id INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  abs_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  hash TEXT NOT NULL,
  indexed_at INTEGER NOT NULL,
  UNIQUE (root_id, rel_path)
);
CREATE INDEX files_abs_path ON files (abs_path);

CREATE TABLE chunks (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  text TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  UNIQUE (file_id, ordinal)
);

CREATE VIRTUAL TABLE chunks_fts USING fts5(
  text,
  content = 'chunks',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts (chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER chunks_au AFTER UPDATE OF text ON chunks BEGIN
  INSERT INTO chunks_fts (chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO chunks_fts (rowid, text) VALUES (new.id, new.text);
END;
`,
  },
  {
    version: 2,
    // Vectors for semantic search. One row per chunk, deleted with its chunk (ON DELETE CASCADE,
    // which runs because foreign_keys is on). The vector is dim little-endian float32 values.
    // meta records which model the index uses; only that model's vectors are kept.
    sql: `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE vectors (
  chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  dtype TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL
);
CREATE INDEX vectors_model ON vectors (model_id, dtype);
`,
  },
  {
    version: 3,
    // Documents. A chunk says where it is in its file with a location kind: 'lines' (the old
    // start_line and end_line, which stay and keep their meaning), 'page' (loc_page, for PDFs) or
    // 'heading' (loc_heading, a JSON array of the heading path, for Word files). Rows that exist
    // become 'lines' through the column default. A file records which extractor read it, so that
    // a changed extractor is noticed; every file that exists was read by the plain text
    // extractor, because nothing else existed.
    sql: `
ALTER TABLE files ADD COLUMN extractor TEXT NOT NULL DEFAULT '';
UPDATE files SET extractor = 'plain-text@1';
ALTER TABLE chunks ADD COLUMN loc_kind TEXT NOT NULL DEFAULT 'lines';
ALTER TABLE chunks ADD COLUMN loc_page INTEGER;
ALTER TABLE chunks ADD COLUMN loc_heading TEXT;
`,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
