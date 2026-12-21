import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { LineChunker } from './chunk/lines.js';
import type { Chunker } from './chunk/types.js';
import { walk, type WalkSkipReason } from './crawl/walk.js';
import { defaultExtractors, extractText } from './extract/text.js';
import type { ExtractSkipReason, Extractor } from './extract/types.js';
import { CliError } from './errors.js';
import type { Store } from './store/types.js';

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

export async function indexRoot(
  store: Store,
  root: string,
  options: IndexOptions,
): Promise<IndexSummary> {
  const started = Date.now();
  const extractors = options.extractors ?? defaultExtractors;
  const chunker = options.chunker ?? new LineChunker();
  const rootRecord = store.upsertRoot(root);
  // If the chunk settings changed since the files were last read, every file is read again so
  // all chunks follow the current settings.
  const known = store.getMeta('chunker');
  const rechunk = known !== null && known !== chunker.id;
  const existing = new Map(store.listFiles(rootRecord.id).map((f) => [f.relPath, f]));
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

  let seen = 0;
  const walkOptions = {
    root,
    maxFileSize: options.maxFileSize,
    ...(options.excludeAbs ? { excludeAbs: options.excludeAbs } : {}),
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

    const previous = existing.get(event.relPath);
    if (
      !rechunk &&
      previous &&
      previous.size === event.size &&
      previous.mtimeMs === event.mtimeMs
    ) {
      keep.add(event.relPath);
      summary.unchanged++;
      continue;
    }

    let data: Buffer;
    try {
      data = await readFile(event.absPath);
    } catch {
      skip('unreadable');
      keep.add(event.relPath);
      continue;
    }
    const extracted = extractText(extractors, { relPath: event.relPath, data });
    if (extracted.kind === 'skip') {
      skip(extracted.reason);
      continue;
    }

    const hash = createHash('sha256').update(data).digest('hex');
    keep.add(event.relPath);
    if (!rechunk && previous && previous.hash === hash) {
      store.touchFile(previous.id, event.size, event.mtimeMs);
      summary.unchanged++;
      continue;
    }
    const chunks = chunker.chunk(extracted.text);
    store.writeFile({
      rootId: rootRecord.id,
      relPath: event.relPath,
      absPath: event.absPath,
      size: event.size,
      mtimeMs: event.mtimeMs,
      hash,
      chunks,
    });
    summary.chunks += chunks.length;
    if (previous) summary.updated++;
    else summary.added++;
  }

  for (const [relPath, file] of existing) {
    if (keep.has(relPath)) continue;
    store.removeFile(file.id);
    summary.removed++;
  }
  store.setMeta('chunker', chunker.id);
  store.markRootIndexed(rootRecord.id, (options.now ?? Date.now)());
  summary.millis = Date.now() - started;
  return summary;
}
