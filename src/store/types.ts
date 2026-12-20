/**
 * The storage interface. Everything outside src/store/sqlite.ts depends on this, not on
 * better-sqlite3, so the binding can be swapped later (for example for node:sqlite).
 */

export interface RootRecord {
  id: number;
  path: string;
  addedAt: number;
  lastIndexedAt: number | null;
}

export interface FileRecord {
  id: number;
  relPath: string;
  size: number;
  mtimeMs: number;
  hash: string;
}

export interface ChunkInput {
  ordinal: number;
  text: string;
  startLine: number;
  endLine: number;
}

export interface FileWrite {
  rootId: number;
  /** Path relative to the root, always with "/" separators. */
  relPath: string;
  absPath: string;
  size: number;
  mtimeMs: number;
  hash: string;
  chunks: readonly ChunkInput[];
}

export interface SearchOptions {
  limit: number;
  /** Only files whose absolute path starts with this prefix (a folder path plus separator). */
  pathPrefix?: string;
}

export interface SearchHit {
  rootPath: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  /** Higher is better. */
  score: number;
  /** Snippet text with the matched terms between \u0001 and \u0002. */
  snippet: string;
}

export interface StoreStats {
  schemaVersion: number;
  roots: number;
  files: number;
  chunks: number;
  lastIndexedAt: number | null;
  dbBytes: number;
}

export interface RemovedCounts {
  files: number;
  chunks: number;
}

export interface Store {
  readonly path: string;
  upsertRoot(path: string): RootRecord;
  findRoot(path: string): RootRecord | undefined;
  listRoots(): RootRecord[];
  markRootIndexed(rootId: number, at: number): void;
  listFiles(rootId: number): FileRecord[];
  /** Replaces the file's chunks (and the file row) in one transaction. */
  writeFile(file: FileWrite): void;
  /** Only updates size and mtime, used when the content hash did not change. */
  touchFile(fileId: number, size: number, mtimeMs: number): void;
  removeFile(fileId: number): void;
  removeRoot(rootId: number): RemovedCounts;
  removeAll(): RemovedCounts;
  /** `ftsQuery` must come from buildFtsQuery. */
  search(ftsQuery: string, options: SearchOptions): SearchHit[];
  stats(): StoreStats;
  close(): void;
}
