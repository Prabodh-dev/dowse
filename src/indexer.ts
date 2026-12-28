import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { chunkSections } from './chunk/sections.js';
import { LineChunker } from './chunk/lines.js';
import type { Chunker } from './chunk/types.js';
import type { IgnoreStack } from './crawl/ignoreStack.js';
import { walk, type WalkSkipReason } from './crawl/walk.js';
import { createDefaultExtractors } from './extract/defaults.js';
import { extractText, extractorFor, extractorId } from './extract/text.js';
import type { DocumentLimits, ExtractSkipReason, Extractor } from './extract/types.js';
import type { Clock } from './watch/clock.js';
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
  /** Every skipped file with its reason, for `--verbose`. */
  skippedFiles: { relPath: string; reason: SkipReason }[];
  millis: number;
  /** True when the chunk settings changed and every file was read again. */
  rechunked: boolean;
}

export interface IndexOptions {
  /** The cap for text files. */
  maxFileSize: number;
  /** The cap for PDF and Word files. Defaults to the cap for text files. */
  maxDocumentSize?: number;
  /** Limits for reading documents (pages, unpacked size, time). */
  limits?: DocumentLimits;
  clock?: Clock;
  /** Folders that must never be indexed, such as dowse's own data folder. */
  excludeAbs?: readonly string[];
  extractors?: readonly Extractor[];
  chunker?: Chunker;
  onProgress?: (filesSeen: number) => void;
  now?: () => number;
}

export const DEFAULT_MAX_FILE_SIZE = 1024 * 1024;
/** PDF and Word files are bigger than text for the same amount of words. */
export const DEFAULT_MAX_DOCUMENT_SIZE = 50 * 1024 * 1024;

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
  const extractor = extractorFor(ctx.extractors, file.relPath);
  const extractorName = extractor ? extractorId(extractor) : '';
  // A file is left alone when it looks the same and the same extractor read it. A new version of
  // the extractor (or of the chunk settings it is tied to) reads it again.
  if (
    !ctx.rechunk &&
    previous &&
    previous.size === file.size &&
    previous.mtimeMs === file.mtimeMs &&
    previous.extractor === extractorName
  ) {
    return { outcome: 'unchanged' };
  }
  let data: Buffer;
  try {
    data = await readFile(file.absPath);
  } catch {
    return { outcome: 'skipped', reason: 'unreadable', keep: true };
  }
  const extracted = await extractText(ctx.extractors, { relPath: file.relPath, data });
  if (extracted.kind === 'skip') {
    // Running out of time says nothing about the file, so what the index has stays.
    return { outcome: 'skipped', reason: extracted.reason, keep: extracted.reason === 'timedOut' };
  }
  const hash = createHash('sha256').update(data).digest('hex');
  if (!ctx.rechunk && previous && previous.hash === hash && previous.extractor === extractorName) {
    ctx.store.touchFile(previous.id, file.size, file.mtimeMs);
    return { outcome: 'unchanged' };
  }
  const chunks =
    extracted.kind === 'document'
      ? chunkSections(extracted.sections)
      : ctx.chunker.chunk(extracted.text);
  ctx.store.writeFile({
    rootId: ctx.rootId,
    relPath: file.relPath,
    absPath: file.absPath,
    size: file.size,
    mtimeMs: file.mtimeMs,
    hash,
    extractor: extractorName,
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
  const owned = options.extractors
    ? undefined
    : createDefaultExtractors({
        ...(options.limits ? { limits: options.limits } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
      });
  const extractors = options.extractors ?? owned?.extractors ?? [];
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
    skippedFiles: [],
    millis: 0,
    rechunked: rechunk,
  };
  const skip = (reason: SkipReason, relPath: string): void => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
    summary.skippedFiles.push({ relPath, reason });
  };
  const ingest: IngestContext = { store, rootId: rootRecord.id, extractors, chunker, rechunk };

  let seen = 0;
  const walkOptions = {
    root,
    maxFileSize: options.maxFileSize,
    ...(options.maxDocumentSize === undefined ? {} : { maxDocumentSize: options.maxDocumentSize }),
    ...(options.excludeAbs ? { excludeAbs: options.excludeAbs } : {}),
    ...(!whole && scope.parentStack
      ? { start: { relDir: scope.relDir, parentStack: scope.parentStack } }
      : {}),
  };
  try {
    for await (const event of walk(walkOptions)) {
      seen++;
      if (seen % 50 === 0) options.onProgress?.(seen);
      if (event.kind === 'skip') {
        skip(event.reason, event.relPath);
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
          skip(result.reason, event.relPath);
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
  } finally {
    await owned?.close();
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
