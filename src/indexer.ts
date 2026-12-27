import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { LineChunker } from './chunk/lines.js';
import type { Chunker } from './chunk/types.js';
import type { IgnoreStack } from './crawl/ignoreStack.js';
import { walk, type WalkSkipReason } from './crawl/walk.js';
import { defaultExtractors, extractText } from './extract/text.js';
import type { ExtractSkipReason, Extractor } from './extract/types.js';
import { CliError } from './errors.js';
import type { FileRecord, Store } from './store/types.js';

export type SkipReason = WalkSkipReason | ExtractSkipReason;

export interface IndexSummary {
  root: string;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  chunks: number;
  skipped: Partial<Record<SkipReason, number>>;
  millis: number;
  /** True when the chunk settings changed and every file was read again. */
  rechunked: boolean;
}

export interface IndexOptions {
  maxFileSize: number;
  /** Folders that must never be indexed, such as dowse's own data folder. */
  excludeAbs?: readonly string[];
  extractors?: readonly Extractor[];
  chunker?: Chunker;
  onProgress?: (filesSeen: number) => void;
  now?: () => number;
}

export const DEFAULT_MAX_FILE_SIZE = 1024 * 1024;

/** Resolves a user supplied folder to the real path used as the root key. */
export async function resolveRoot(input: string, cwd: string): Promise<string> {
  const abs = path.resolve(cwd, input);
  let real: string;
  try {
    real = await realpath(abs);
  } catch {
    throw new CliError(`cannot read folder '${input}': it does not exist or is not accessible`);
  }
  const st = await stat(real);
  if (!st.isDirectory()) throw new CliError(`'${input}' is not a folder`);
  return real;
}

/** What happened to one file that was read from disk. */
export type IngestResult =
  | { outcome: 'added' | 'updated'; chunks: number }
  | { outcome: 'unchanged' }
  /** `keep` is true when the index should still hold what it has for the file. */
  | { outcome: 'skipped'; reason: SkipReason; keep: boolean };

export interface IngestContext {
  store: Store;
  rootId: number;
  extractors: readonly Extractor[];
  chunker: Chunker;
  /** True when every file has to be cut again whatever its size and time say. */
  rechunk: boolean;
}

/**
 * Brings one file into the index: unchanged files (same size and time, or same hash) are left
 * alone, others are read, cut into chunks and written. The crawler and the watcher both use
 * this, so a file ends up in the index the same way whichever of them found it.
 */
export async function ingestFile(
  ctx: IngestContext,
  file: { absPath: string; relPath: string; size: number; mtimeMs: number },
  previous: FileRecord | undefined,
): Promise<IngestResult> {
  if (
    !ctx.rechunk &&
    previous &&
    previous.size === file.size &&
    previous.mtimeMs === file.mtimeMs
  ) {
    return { outcome: 'unchanged' };
  }
  let data: Buffer;
  try {
    data = await readFile(file.absPath);
  } catch {
    return { outcome: 'skipped', reason: 'unreadable', keep: true };
  }
  const extracted = extractText(ctx.extractors, { relPath: file.relPath, data });
  if (extracted.kind === 'skip') {
    return { outcome: 'skipped', reason: extracted.reason, keep: false };
  }
  const hash = createHash('sha256').update(data).digest('hex');
  if (!ctx.rechunk && previous && previous.hash === hash) {
    ctx.store.touchFile(previous.id, file.size, file.mtimeMs);
    return { outcome: 'unchanged' };
  }
  const chunks = ctx.chunker.chunk(extracted.text);
  ctx.store.writeFile({
    rootId: ctx.rootId,
    relPath: file.relPath,
    absPath: file.absPath,
    size: file.size,
    mtimeMs: file.mtimeMs,
    hash,
    chunks,
  });
  return { outcome: previous ? 'updated' : 'added', chunks: chunks.length };
}

export interface TreeScope {
  /** The folder to read again, below the root ("" is the whole root). */
  relDir: string;
  /** For a folder below the root: the ignore stack of the folder that holds it. */
  parentStack?: IgnoreStack;
}

async function indexTree(
  store: Store,
  root: string,
  options: IndexOptions,
  scope: TreeScope,
): Promise<IndexSummary> {
  const started = Date.now();
  const extractors = options.extractors ?? defaultExtractors;
  const chunker = options.chunker ?? new LineChunker();
  const rootRecord = store.upsertRoot(root);
  const whole = scope.relDir === '';
  // If the chunk settings changed since the files were last read, every file is read again so
  // all chunks follow the current settings. Only a pass over the whole root can notice that.
  const known = store.getMeta('chunker');
  const rechunk = whole && known !== null && known !== chunker.id;
  const existing = new Map(
    store.listFilesUnder(rootRecord.id, scope.relDir).map((f) => [f.relPath, f]),
  );
  /** Files that must stay in the index after this run. */
  const keep = new Set<string>();
  const summary: IndexSummary = {
    root,
    added: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    chunks: 0,
    skipped: {},
    millis: 0,
    rechunked: rechunk,
  };
  const skip = (reason: SkipReason): void => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
  };
  const ingest: IngestContext = { store, rootId: rootRecord.id, extractors, chunker, rechunk };

  let seen = 0;
  const walkOptions = {
    root,
    maxFileSize: options.maxFileSize,
    ...(options.excludeAbs ? { excludeAbs: options.excludeAbs } : {}),
    ...(!whole && scope.parentStack
      ? { start: { relDir: scope.relDir, parentStack: scope.parentStack } }
      : {}),
  };
  for await (const event of walk(walkOptions)) {
    seen++;
    if (seen % 50 === 0) options.onProgress?.(seen);
    if (event.kind === 'skip') {
      skip(event.reason);
      // A file we could not read this time keeps whatever the index already has for it.
      if (event.reason === 'unreadable') keep.add(event.relPath);
      continue;
    }
    const result = await ingestFile(ingest, event, existing.get(event.relPath));
    switch (result.outcome) {
      case 'unchanged':
        keep.add(event.relPath);
        summary.unchanged++;
        break;
      case 'skipped':
        skip(result.reason);
        if (result.keep) keep.add(event.relPath);
        break;
      case 'added':
      case 'updated':
        keep.add(event.relPath);
        summary.chunks += result.chunks;
        summary[result.outcome]++;
        break;
    }
  }

  for (const [relPath, file] of existing) {
    if (keep.has(relPath)) continue;
    store.removeFile(file.id);
    summary.removed++;
  }
  if (whole) store.setMeta('chunker', chunker.id);
  store.markRootIndexed(rootRecord.id, (options.now ?? Date.now)());
  summary.millis = Date.now() - started;
  return summary;
}

export function indexRoot(
  store: Store,
  root: string,
  options: IndexOptions,
): Promise<IndexSummary> {
  return indexTree(store, root, options, { relDir: '' });
}

/** Reads one folder of a root again (the folder and everything below it). */
export function indexFolder(
  store: Store,
  root: string,
  options: IndexOptions,
  scope: TreeScope,
): Promise<IndexSummary> {
  return indexTree(store, root, options, scope);
}
