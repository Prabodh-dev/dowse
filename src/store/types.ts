import type { Location } from '../extract/types.js';
import type { VectorBlock } from '../vector/types.js';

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
  /** The extractor (name and version) that read the file, as stored. */
  extractor: string;
}

export interface ChunkInput {
  ordinal: number;
  text: string;
  /** Lines of a text file. 0 for a chunk of a document. */
  startLine: number;
  endLine: number;
  /** Absent for text files. */
  location?: Exclude<Location, { kind: 'lines' }>;
}

export interface FileWrite {
  rootId: number;
  /** Path relative to the root, always with "/" separators. */
  relPath: string;
  absPath: string;
  size: number;
  mtimeMs: number;
  hash: string;
  /** The extractor that read the file. Plain text when left out. */
  extractor?: string;
  chunks: readonly ChunkInput[];
}

export interface SearchOptions {
  limit: number;
  /** Only files whose absolute path starts with this prefix (a folder path plus separator). */
  pathPrefix?: string;
}

export interface SearchHit {
  chunkId: number;
  rootPath: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  location: Location;
  /** Higher is better. */
  score: number;
  /** Snippet text with the matched terms between \u0001 and \u0002. */
  snippet: string;
}

/** The model whose vectors the index holds. */
export interface IndexModel {
  modelId: string;
  dtype: string;
  dim: number;
}

export interface ChunkText {
  id: number;
  text: string;
}

export interface VectorRow {
  chunkId: number;
  vector: Float32Array;
}

export interface StoreStats {
  schemaVersion: number;
  /** Chunks that have a vector, and chunks that still need one. */
  embedded: number;
  missing: number;
  indexModel: IndexModel | null;
  roots: number;
  files: number;
  chunks: number;
  lastIndexedAt: number | null;
  dbBytes: number;
}

export interface ChunkHit {
  chunkId: number;
  rootPath: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  location: Location;
  text: string;
}

export interface RemovedCounts {
  files: number;
  chunks: number;
}

/** What the vector cache file is checked against: all read at one moment. */
export interface VectorState {
  /** Increased by every change to the vectors or to the chunks they belong to. */
  generation: number;
  /** How many vectors the database holds for the model. */
  count: number;
  model: IndexModel;
}

export interface Store {
  readonly path: string;
  upsertRoot(path: string): RootRecord;
  findRoot(path: string): RootRecord | undefined;
  listRoots(): RootRecord[];
  markRootIndexed(rootId: number, at: number): void;
  listFiles(rootId: number): FileRecord[];
  /** The file at exactly this path of the root, if it is indexed. */
  findFile(rootId: number, relPath: string): FileRecord | undefined;
  /** The indexed files at this path or below it (a path "a" covers "a" and "a/b.txt"). */
  listFilesUnder(rootId: number, relPath: string): FileRecord[];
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
  /** SQLite's quick integrity check: 'ok', or the first problem it found. */
  quickCheck(): string;

  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;

  getIndexModel(): IndexModel | null;
  /**
   * Makes `model` the one the index uses. If it differs from the current one, every stored
   * vector is deleted first (vectors of two models are never mixed). Returns how many were deleted.
   */
  useIndexModel(model: IndexModel): number;
  /** The next chunks (in id order) that have no vector. */
  chunksMissingVectors(limit: number): ChunkText[];
  /** Stores vectors for the index model in one transaction. */
  writeVectors(model: IndexModel, rows: readonly VectorRow[]): void;
  /** All vectors of a model in one block, optionally only for files under a path prefix. */
  loadVectors(model: IndexModel, pathPrefix?: string): VectorBlock;
  /** The generation and the vector count of the model, read in one transaction. */
  vectorState(model: IndexModel): VectorState;
  /**
   * Reads all vectors of a model. `fromCache` gets the state of the database, read in the same
   * transaction, and may return the vectors from a cache it has checked against that state;
   * when it returns undefined the vectors are read from the database.
   */
  loadVectorsWith(
    model: IndexModel,
    fromCache: (state: VectorState) => VectorBlock | undefined,
  ): VectorBlock;
  /** The state and all vectors of a model, from one read transaction (to build the cache). */
  vectorSnapshot(model: IndexModel): {
    state: VectorState;
    block: VectorBlock;
  };
  /** Chunk details in the order of `chunkIds`. Chunks that no longer exist are left out. */
  chunkHits(chunkIds: readonly number[]): ChunkHit[];
  close(): void;
}
