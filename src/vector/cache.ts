import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { endianness } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { VECTOR_CACHE_FILE_NAME } from '../paths.js';
import type { IndexModel, Store, VectorState } from '../store/types.js';
import type { VectorBlock } from './types.js';

/**
 * A copy of the stored vectors in one flat file, so that a search does not have to read 100,000
 * rows out of SQLite. SQLite stays the source of truth: the file is used only when its header
 * matches what the database says at the moment of reading, and is otherwise ignored. See
 * docs/decisions/0008-vector-cache.md for the layout and the rules.
 */

const MAGIC = 'DOWSEVC\0';
const FORMAT_VERSION = 1;
const HEADER_BYTES = 64;
const MODEL_FIELD = 24;
const DTYPE_FIELD = 8;
/** Temporary files of builds that died are removed when they are older than this. */
const STALE_TEMP_MS = 60_000;
const RENAME_RETRY_DELAYS_MS = [0, 50, 100, 200, 400];
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export type Debug = (line: string) => void;

export function cachePathFor(home: string): string {
  return path.join(home, VECTOR_CACHE_FILE_NAME);
}

/** DOWSE_VECTOR_CACHE=off turns the cache off, for reading and for writing. */
export function cacheEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return (env['DOWSE_VECTOR_CACHE'] ?? '').trim().toLowerCase() !== 'off';
}

function littleEndianHost(): boolean {
  return endianness() === 'LE';
}

/** The size of a valid file with this many vectors of this dimension. */
export function expectedBytes(count: number, dimension: number): number {
  return HEADER_BYTES + 8 * count + 4 * count * dimension;
}

function fits(text: string, bytes: number): boolean {
  return Buffer.byteLength(text, 'utf8') <= bytes;
}

function encodeHeader(state: VectorState): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write(MAGIC, 0, 'latin1');
  header.writeUInt32LE(FORMAT_VERSION, 8);
  header.writeUInt32LE(state.model.dim, 12);
  header.writeUInt32LE(state.count, 16);
  header.writeBigUInt64LE(BigInt(state.generation), 24);
  header.write(state.model.modelId, 32, MODEL_FIELD, 'utf8');
  header.write(state.model.dtype, 32 + MODEL_FIELD, DTYPE_FIELD, 'utf8');
  return header;
}

function readText(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? length : end).toString('utf8');
}

/** Why a header is not the one for this state, or undefined when it is. */
function headerProblem(header: Buffer, state: VectorState): string | undefined {
  if (header.toString('latin1', 0, 8) !== MAGIC) return 'not a vector cache';
  if (header.readUInt32LE(8) !== FORMAT_VERSION) return 'another format version';
  if (header.readUInt32LE(12) !== state.model.dim) return 'another dimension';
  if (header.readUInt32LE(16) !== state.count) return 'another number of vectors';
  if (header.readBigUInt64LE(24) !== BigInt(state.generation)) return 'older than the database';
  if (readText(header, 32, MODEL_FIELD) !== state.model.modelId) return 'another model';
  if (readText(header, 32 + MODEL_FIELD, DTYPE_FIELD) !== state.model.dtype) return 'another dtype';
  return undefined;
}

export type CacheRead = { ok: true; block: VectorBlock } | { ok: false; reason: string };

/**
 * Reads the cache if it is valid for `state`. Checks the header and the size of the file; the
 * contents are not hashed. Never throws; closes the file on every path.
 */
export function readCache(file: string, state: VectorState, wholeFile = true): CacheRead {
  if (!littleEndianHost()) return { ok: false, reason: 'big-endian host' };
  if (state.count === 0) return { ok: false, reason: 'no vectors' };
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const wanted = expectedBytes(state.count, state.model.dim);
    if (size !== wanted) return { ok: false, reason: `size ${size}, expected ${wanted}` };
    const header = Buffer.alloc(HEADER_BYTES);
    if (readSync(fd, header, 0, HEADER_BYTES, 0) !== HEADER_BYTES) {
      return { ok: false, reason: 'short header' };
    }
    const problem = headerProblem(header, state);
    if (problem !== undefined) return { ok: false, reason: problem };
    if (!wholeFile)
      return { ok: true, block: { ids: [], data: new Float32Array(0), dimension: 0 } };
    // A fresh ArrayBuffer is aligned, so the typed arrays below are views, not copies.
    const body = new ArrayBuffer(size - HEADER_BYTES);
    const bytes = new Uint8Array(body);
    let done = 0;
    while (done < bytes.length) {
      const n = readSync(fd, bytes, done, bytes.length - done, HEADER_BYTES + done);
      if (n === 0) return { ok: false, reason: 'file ended early' };
      done += n;
    }
    const ids = new Float64Array(body, 0, state.count);
    const data = new Float32Array(body, 8 * state.count, state.count * state.model.dim);
    return { ok: true, block: { ids: Array.from(ids), data, dimension: state.model.dim } };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'ENOENT' ? 'no file' : `unreadable (${code ?? 'error'})` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The vectors of the model for an unscoped search: from the cache when it is valid for the state
 * of the database, read inside the same transaction, and from SQLite otherwise.
 */
export function loadVectorsCached(
  store: Store,
  model: IndexModel,
  file: string,
  debug?: Debug,
): VectorBlock {
  return store.loadVectorsWith(model, (state) => {
    const result = readCache(file, state);
    if (result.ok) return result.block;
    debug?.(`vector cache not used: ${result.reason}`);
    return undefined;
  });
}

export type CacheStatus =
  { exists: false } | { exists: true; bytes: number; current: boolean; reason?: string };

/** For `dowse doctor`: looks, changes nothing. */
export function inspectCache(store: Store, model: IndexModel | null, file: string): CacheStatus {
  let bytes: number;
  try {
    bytes = statSync(file).size;
  } catch {
    return { exists: false };
  }
  if (!model) return { exists: true, bytes, current: false, reason: 'the index has no vectors' };
  const result = readCache(file, store.vectorState(model), false);
  return result.ok
    ? { exists: true, bytes, current: true }
    : { exists: true, bytes, current: false, reason: result.reason };
}

export function removeCache(file: string): void {
  for (const target of [file, ...tempFiles(file).map((t) => t.file)]) {
    try {
      unlinkSync(target);
    } catch {
      // Not there, or held open for now; the next build replaces it.
    }
  }
}

function tempFiles(file: string): { file: string; mtimeMs: number }[] {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  const found: { file: string; mtimeMs: number }[] = [];
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const full = path.join(dir, name);
      try {
        found.push({ file: full, mtimeMs: statSync(full).mtimeMs });
      } catch {
        // gone already
      }
    }
  } catch {
    // no folder, nothing to clean
  }
  return found;
}

function writeAll(fd: number, bytes: Uint8Array): void {
  let done = 0;
  while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done);
}

export type BuildResult = 'written' | 'current' | 'skipped' | 'failed';

/**
 * Writes the cache for the current state of the database. The vectors and the state come from one
 * read transaction; the file is written under a temporary name, flushed, and renamed over the
 * final name, so the final name never holds half a file. Never throws: a failed build leaves the
 * old file (which stays invalid if it is stale) and the caller carries on.
 */
export async function buildVectorCache(
  store: Store,
  model: IndexModel,
  file: string,
  debug?: Debug,
  now: () => number = Date.now,
): Promise<BuildResult> {
  if (!littleEndianHost()) return 'skipped';
  if (!fits(model.modelId, MODEL_FIELD) || !fits(model.dtype, DTYPE_FIELD)) return 'skipped';
  const temp = `${file}.${process.pid}.tmp`;
  try {
    for (const old of tempFiles(file)) {
      if (old.file !== temp && now() - old.mtimeMs > STALE_TEMP_MS) {
        try {
          unlinkSync(old.file);
        } catch {
          // someone else's, or held open
        }
      }
    }
    const before = store.vectorState(model);
    if (before.count === 0) return 'skipped';
    if (readCache(file, before, false).ok) return 'current';
    const { state, block } = store.vectorSnapshot(model);
    if (state.count === 0 || block.ids.length !== state.count) return 'skipped';
    const fd = openSync(temp, 'w', 0o600);
    try {
      writeAll(fd, encodeHeader(state));
      const ids = new Float64Array(block.ids);
      writeAll(fd, new Uint8Array(ids.buffer, ids.byteOffset, ids.byteLength));
      writeAll(fd, new Uint8Array(block.data.buffer, block.data.byteOffset, block.data.byteLength));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    await renameWithRetries(temp, file);
    return 'written';
  } catch (error) {
    debug?.(`vector cache not written: ${(error as Error).message}`);
    try {
      unlinkSync(temp);
    } catch {
      // never created, or already renamed
    }
    return 'failed';
  }
}

async function renameWithRetries(from: string, to: string): Promise<void> {
  let last: unknown;
  for (const delay of RENAME_RETRY_DELAYS_MS) {
    if (delay > 0) await sleep(delay);
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === undefined || !RETRY_CODES.has(code)) break;
    }
  }
  throw last;
}
