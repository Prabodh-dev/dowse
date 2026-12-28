import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Rules } from '../crawl/classify.js';
import { createDefaultFilter } from '../crawl/defaults.js';
import { DecisionCache, decidePath, type PathDecision } from '../crawl/decide.js';
import { createDefaultExtractors, type ExtractorSet } from '../extract/defaults.js';
import { documentKind } from '../extract/kinds.js';
import { LineChunker } from '../chunk/lines.js';
import {
  indexFolder,
  indexRoot,
  ingestFile,
  type IndexOptions,
  type SkipReason,
} from '../indexer.js';
import type { Store } from '../store/types.js';
import type { Clock, Timer } from './clock.js';
import type { WatchHandle, WatchSource } from './source.js';

/** Names of the files that hold ignore rules. A change to one of them changes the rules. */
const IGNORE_FILES: ReadonlySet<string> = new Set(['.gitignore', '.dowseignore']);

export interface WatcherOptions {
  store: Store;
  /** Real paths of the indexed folders to watch. */
  roots: readonly string[];
  source: WatchSource;
  clock: Clock;
  /** The same settings dowse index uses: size cap, excluded folders, chunker. */
  index: IndexOptions;
  platform: NodeJS.Platform;
  /** Quiet time after the last hint before a batch is processed. */
  debounceMs?: number;
  /** A batch is processed at the latest this long after its first hint, however busy it is. */
  maxWaitMs?: number;
  /** More distinct paths than this in one batch: read the whole folder again instead. */
  burstLimit?: number;
  /** Read every folder again this often (0: never). A safety net for lost hints. */
  rescanEveryMs?: number;
  verbose?: boolean;
  /** One line of output, without a line break. `warn` marks problems. */
  log(line: string, kind?: 'warn'): void;
  /** Called after a batch that changed the index, to embed new chunks. */
  afterBatch?: () => Promise<void>;
}

export const DEFAULT_DEBOUNCE_MS = 500;
export const DEFAULT_MAX_WAIT_MS = 5000;
export const DEFAULT_BURST_LIMIT = 2000;
/** A PDF or Word file that cannot be read is looked at again this many times before giving up. */
export const MAX_DOCUMENT_RETRIES = 3;

interface Tally {
  added: number;
  updated: number;
  removed: number;
  skipped: number;
  /** Paths and what was done with them, for --verbose. */
  notes: string[];
}

function emptyTally(): Tally {
  return { added: 0, updated: 0, removed: 0, skipped: 0, notes: [] };
}

interface RootState {
  path: string;
  handle: WatchHandle | null;
  /** False once the folder is gone or cannot be watched any more. */
  alive: boolean;
  pending: Set<string>;
  /** Read the whole folder again in the next batch. */
  rescan: boolean;
  /** A reason to mention in the log line of the rescan. */
  rescanWhy: string;
}

/**
 * Keeps the index of some folders current. File system events are only hints: what to do about a
 * path is decided by looking at the file system once the events have stopped coming (decidePath,
 * the same rules the crawler uses), never by the kind of event. Hints are collected into sets and
 * processed in batches, one batch at a time.
 */
export class Watcher {
  private readonly states: RootState[];
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly burstLimit: number;
  private readonly rules: Rules;
  private readonly excluded: readonly string[];
  private readonly caseInsensitive: boolean;
  private timer: Timer | null = null;
  private firstHintAt = 0;
  private rescanTimer: Timer | null = null;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;
  private batches = 0;
  /** The options handed to the indexer: the caller's, with the extractors filled in. */
  private readonly indexOptions: IndexOptions;
  private readonly ownedExtractors: ExtractorSet | undefined;
  /** How often a document that could not be read yet has been tried again, by root and path. */
  private readonly retries = new Map<string, number>();

  constructor(private readonly options: WatcherOptions) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.burstLimit = options.burstLimit ?? DEFAULT_BURST_LIMIT;
    this.excluded = (options.index.excludeAbs ?? []).map((p) => path.resolve(p));
    this.rules = {
      isDefaultIgnored: createDefaultFilter(),
      excluded: new Set(this.excluded),
      maxFileSize: options.index.maxFileSize,
      ...(options.index.maxDocumentSize === undefined
        ? {}
        : { maxDocumentSize: options.index.maxDocumentSize }),
    };
    this.ownedExtractors = options.index.extractors
      ? undefined
      : createDefaultExtractors({
          ...(options.index.limits ? { limits: options.index.limits } : {}),
          clock: options.clock,
        });
    this.indexOptions = {
      ...options.index,
      extractors: options.index.extractors ?? this.ownedExtractors?.extractors ?? [],
    };
    this.caseInsensitive = options.platform === 'win32' || options.platform === 'darwin';
    this.states = options.roots.map((root) => ({
      path: root,
      handle: null,
      alive: true,
      pending: new Set(),
      rescan: false,
      rescanWhy: '',
    }));
  }

  /** Number of batches processed so far (for tests). */
  get batchCount(): number {
    return this.batches;
  }

  /** The folders that are still being watched. */
  get watching(): string[] {
    return this.states.filter((s) => s.alive).map((s) => s.path);
  }

  /** Starts watching every folder. Folders that cannot be watched are reported and left out. */
  start(): void {
    for (const state of this.states) this.attach(state);
    this.armRescanTimer();
  }

  private attach(state: RootState): boolean {
    try {
      state.handle = this.options.source.watch(
        state.path,
        (name) => this.onHint(state, name),
        (error) => this.onError(state, error),
      );
      return true;
    } catch (error) {
      state.alive = false;
      state.handle = null;
      this.options.log(`cannot watch ${state.path}: ${messageOf(error)}`, 'warn');
      return false;
    }
  }

  private onHint(state: RootState, name: string | null): void {
    if (this.stopped || !state.alive) return;
    if (name === null || name === '') {
      // The system did not say which path changed.
      this.requestRescan(state, 'the system did not name the changed path');
      return;
    }
    const rel = name
      .split(/[\\/]/)
      .filter((part) => part !== '' && part !== '.')
      .join('/');
    if (rel === '' || rel === '..' || rel.startsWith('../')) return;
    const abs = path.join(state.path, ...rel.split('/'));
    if (this.excluded.some((e) => abs === e || abs.startsWith(e + path.sep))) return;
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    if (IGNORE_FILES.has(base)) {
      this.requestRescan(state, `${base} changed`);
      return;
    }
    if (!state.rescan) {
      state.pending.add(rel);
      if (state.pending.size > this.burstLimit) {
        this.requestRescan(state, `more than ${this.burstLimit} paths changed at once`);
        return;
      }
    }
    this.schedule();
  }

  private requestRescan(state: RootState, why: string): void {
    state.rescan = true;
    if (state.rescanWhy === '') state.rescanWhy = why;
    state.pending.clear();
    this.schedule();
  }

  private onError(state: RootState, error: Error): void {
    if (this.stopped) return;
    this.options.log(`watch error in ${state.path}: ${error.message}`, 'warn');
    // The watch may be dead. Start a new one, and read the folder again to catch up on whatever
    // happened in the meantime. If a new watch cannot be made, the folder is dropped.
    try {
      state.handle?.close();
    } catch {
      // Already closed.
    }
    state.handle = null;
    this.requestRescan(state, 'the watcher reported an error');
    this.queue = this.queue.then(async () => {
      if (this.stopped || !state.alive) return;
      if (!(await isFolder(state.path))) return; // the batch will say the folder is gone
      this.attach(state);
    });
  }

  private schedule(): void {
    if (this.stopped) return;
    const now = this.options.clock.now();
    if (this.timer === null) this.firstHintAt = now;
    else this.timer.cancel();
    const wait = Math.max(0, Math.min(this.debounceMs, this.firstHintAt + this.maxWaitMs - now));
    this.timer = this.options.clock.setTimeout(() => this.flush(), wait);
  }

  private flush(): void {
    this.timer = null;
    if (this.stopped) return;
    const work = this.states
      .filter((s) => s.alive && (s.rescan || s.pending.size > 0))
      .map((s) => {
        const item = { state: s, paths: [...s.pending].sort(), rescan: s.rescan, why: s.rescanWhy };
        s.pending = new Set();
        s.rescan = false;
        s.rescanWhy = '';
        return item;
      });
    if (work.length === 0) return;
    this.queue = this.queue
      .then(() => this.processBatch(work))
      .catch((error: unknown) => {
        this.options.log(`error while updating the index: ${messageOf(error)}`, 'warn');
      });
  }

  private armRescanTimer(): void {
    const every = this.options.rescanEveryMs ?? 0;
    if (every <= 0 || this.stopped) return;
    this.rescanTimer = this.options.clock.setTimeout(() => {
      for (const s of this.states) if (s.alive) this.requestRescan(s, 'periodic check');
      this.armRescanTimer();
    }, every);
  }

  /** Resolves when every batch that has been started or is waiting has been processed. */
  async idle(): Promise<void> {
    let seen: Promise<void>;
    do {
      seen = this.queue;
      await seen;
    } while (seen !== this.queue);
  }

  /**
   * Stops watching. A batch that is being processed is finished; hints that have not been turned
   * into a batch yet are dropped (the next start catches up with them).
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.timer?.cancel();
    this.rescanTimer?.cancel();
    for (const s of this.states) {
      try {
        s.handle?.close();
      } catch {
        // Already closed.
      }
      s.handle = null;
    }
    await this.queue;
    await this.ownedExtractors?.close();
  }

  private async processBatch(
    work: { state: RootState; paths: string[]; rescan: boolean; why: string }[],
  ): Promise<void> {
    this.batches++;
    const tally = emptyTally();
    const verbose = this.options.verbose === true;
    let paths = 0;
    for (const { state, paths: rels, rescan, why } of work) {
      if (!(await isFolder(state.path))) {
        state.alive = false;
        try {
          state.handle?.close();
        } catch {
          // Already closed.
        }
        state.handle = null;
        this.options.log(
          `${state.path} is gone or cannot be read. It is no longer watched, and its index is left as it is ` +
            `('dowse forget' removes it). Still watching: ${this.watching.join(', ') || 'nothing'}`,
          'warn',
        );
        continue;
      }
      paths += rels.length;
      try {
        if (rescan) {
          if (verbose) tally.notes.push(`${state.path}: read again (${why})`);
          const summary = await indexRoot(this.options.store, state.path, this.indexOptions);
          addSummary(tally, summary);
        } else {
          await this.applyPaths(state, rels, tally);
        }
      } catch (error) {
        this.options.log(`error in ${state.path}: ${messageOf(error)}`, 'warn');
        if (!rescan) {
          // Do not lose the changes of this batch: read the whole folder again.
          const retry = await indexRoot(this.options.store, state.path, this.indexOptions);
          addSummary(tally, retry);
        }
      }
    }
    const changed = tally.added + tally.updated + tally.removed > 0;
    if (changed || tally.skipped > 0 || verbose) {
      this.options.log(
        `${stamp(this.options.clock.now())}  added ${tally.added}, updated ${tally.updated}, removed ${tally.removed}, skipped ${tally.skipped}` +
          (verbose ? ` (${paths} paths)` : ''),
      );
      if (verbose) for (const note of tally.notes) this.options.log(`  ${note}`);
    }
    if (changed && this.options.afterBatch) {
      try {
        await this.options.afterBatch();
      } catch (error) {
        this.options.log(`error while embedding: ${messageOf(error)}`, 'warn');
      }
    }
  }

  /** Looks at a document again after the next quiet period, a few times at most. */
  private retryLater(state: RootState, rel: string, tally: Tally): void {
    const key = `${state.path}\0${rel}`;
    const tried = this.retries.get(key) ?? 0;
    if (tried >= MAX_DOCUMENT_RETRIES || this.stopped || state.rescan) return;
    this.retries.set(key, tried + 1);
    state.pending.add(rel);
    if (this.options.verbose) {
      tally.notes.push(
        `${rel} could not be read yet (it may still be being written); will try again`,
      );
    }
    this.schedule();
  }

  private async applyPaths(state: RootState, rels: readonly string[], tally: Tally): Promise<void> {
    const { store } = this.options;
    const root = store.upsertRoot(state.path);
    const cache = new DecisionCache();
    const decide = {
      root: state.path,
      rules: this.rules,
      caseInsensitive: this.caseInsensitive,
      cache,
    };
    const ingest = {
      store,
      rootId: root.id,
      extractors: this.indexOptions.extractors ?? [],
      chunker: this.options.index.chunker ?? new LineChunker(),
      rechunk: false,
    };
    /** Folders that were read again whole; paths below them need no second look. */
    const covered: string[] = [];
    const skipped = new Set<string>();
    const noteSkip = (rel: string, reason: SkipReason): void => {
      if (skipped.has(rel)) return;
      skipped.add(rel);
      tally.skipped++;
      if (this.options.verbose) tally.notes.push(`skipped ${rel} (${reason})`);
    };
    const removeUnder = (rel: string): void => {
      for (const file of store.listFilesUnder(root.id, rel)) {
        store.removeFile(file.id);
        tally.removed++;
        if (this.options.verbose) tally.notes.push(`removed ${file.relPath}`);
      }
    };

    for (const rel of rels) {
      if (covered.some((c) => rel === c || rel.startsWith(`${c}/`))) continue;
      const decision: PathDecision = await decidePath(decide, rel);
      switch (decision.kind) {
        case 'missing':
        case 'ignored':
          removeUnder(decision.relPath);
          break;
        case 'skip':
          if (decision.reason !== 'unreadable') removeUnder(decision.relPath);
          noteSkip(decision.relPath, decision.reason);
          break;
        case 'file': {
          const previous = store.findFile(root.id, decision.relPath);
          const result = await ingestFile(ingest, decision, previous);
          switch (result.outcome) {
            case 'added':
            case 'updated':
              tally[result.outcome]++;
              this.retries.delete(`${state.path}\0${decision.relPath}`);
              if (this.options.verbose) tally.notes.push(`${result.outcome} ${decision.relPath}`);
              break;
            case 'skipped':
              noteSkip(decision.relPath, result.reason);
              // A document that is still being copied or saved looks corrupt for a moment.
              if (result.reason === 'corrupt' && documentKind(decision.relPath)) {
                this.retryLater(state, decision.relPath, tally);
              }
              if (!result.keep && previous) {
                store.removeFile(previous.id);
                tally.removed++;
              }
              break;
            case 'unchanged':
              break;
          }
          break;
        }
        case 'dir': {
          covered.push(decision.relPath);
          const summary = await indexFolder(store, state.path, this.indexOptions, {
            relDir: decision.relPath,
            parentStack: decision.parentStack,
          });
          addSummary(tally, summary);
          break;
        }
      }
    }
    store.markRootIndexed(root.id, this.options.clock.now());
  }
}

function addSummary(
  tally: Tally,
  s: {
    added: number;
    updated: number;
    removed: number;
    skipped: Partial<Record<SkipReason, number>>;
  },
): void {
  tally.added += s.added;
  tally.updated += s.updated;
  tally.removed += s.removed;
  tally.skipped += Object.values(s.skipped).reduce((sum, n) => sum + n, 0);
}

async function isFolder(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** "2026-12-27T10:15:30Z" */
export function stamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}
