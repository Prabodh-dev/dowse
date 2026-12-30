import { existsSync } from 'node:fs';
import { workerCount } from '../embed/pool.js';
import type { Embedder } from '../embed/types.js';
import { embedMissing, modelOf } from '../embedding.js';
import { CliError, UsageError } from '../errors.js';
import { indexRoot, resolveRoot } from '../indexer.js';
import { openStore } from '../store/index.js';
import type { Store } from '../store/types.js';
import type { Context } from '../context.js';
import { systemClock, type Clock, type Timer } from '../watch/clock.js';
import { acquireLock, lockPath, runningWatcher } from '../watch/lock.js';
import { fsWatchSource } from '../watch/source.js';
import { DEFAULT_DEBOUNCE_MS, Watcher, stamp } from '../watch/watcher.js';
import { chooseModel, describeSummary, embedStage, refreshVectorCache } from './index.js';
import { LIMIT_OPTIONS, parseLimits } from './limits.js';
import { dbPathFor, homeFor, parse, providerFor } from './shared.js';

export const WATCH_USAGE =
  'dowse watch [--verbose] [--no-embed] [--max-file-size <size>] [--max-pages <n>] [--doc-timeout <seconds>] [--debounce <ms>] [--rescan-every <minutes>] [<folder>...]';

/** The embedding model is unloaded after this long without new chunks to embed. */
const EMBEDDER_IDLE_MS = 60_000;
/** How long nothing changes before the vector cache file is written again. */
const CACHE_QUIET_MS = 5_000;

function wholeNumber(text: string, flag: string, min: number, max: number): number {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new UsageError(`${flag} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

/**
 * Watching uses one embedding worker unless DOWSE_WORKERS says otherwise, so that new files are
 * embedded in the background without taking over the machine.
 */
function watchWorkers(ctx: Context): number {
  const raw = ctx.env['DOWSE_WORKERS'];
  return raw !== undefined && raw !== '' ? workerCount(ctx.env) : 1;
}

/** Opens the model when there is something to embed and closes it again when it has been idle. */
class BackgroundEmbedder {
  private embedder: Embedder | null = null;
  private idle: Timer | null = null;

  constructor(
    private readonly ctx: Context,
    private readonly store: Store,
    private readonly modelKey: string,
    private readonly clock: Clock,
    private readonly log: (line: string, kind?: 'warn') => void,
  ) {}

  async embedPending(): Promise<void> {
    this.idle?.cancel();
    this.idle = null;
    if (this.store.stats().missing === 0) return;
    if (!this.embedder) {
      this.embedder = await providerFor(this.ctx).open(this.modelKey, {
        workers: watchWorkers(this.ctx),
      });
      this.store.useIndexModel(modelOf(this.embedder));
    }
    const started = this.clock.now();
    const result = await embedMissing(this.store, this.embedder, { signal: this.ctx.signal });
    if (result.embedded > 0) {
      const seconds = ((this.clock.now() - started) / 1000).toFixed(1);
      this.log(
        `${stamp(this.clock.now())}  embedded ${result.embedded} chunks in ${seconds} s` +
          (result.interrupted ? ' (stopped early; the rest is embedded the next time)' : ''),
      );
    }
    this.idle = this.clock.setTimeout(() => void this.close(), EMBEDDER_IDLE_MS);
  }

  async close(): Promise<void> {
    this.idle?.cancel();
    this.idle = null;
    const embedder = this.embedder;
    this.embedder = null;
    await embedder?.close();
  }
}

/** Resolves when Ctrl+C was pressed (or, for the end-to-end test on Windows, the stop file exists). */
function untilStopped(ctx: Context, clock: Clock): Promise<void> {
  return new Promise((resolve) => {
    const signal = ctx.signal;
    if (signal?.aborted) return resolve();
    signal?.addEventListener('abort', () => resolve(), { once: true });
    const stopFile = ctx.env['DOWSE_WATCH_STOP_FILE'];
    if (stopFile !== undefined && stopFile !== '') {
      const poll = (): void => {
        if (existsSync(stopFile)) resolve();
        else clock.setTimeout(poll, 200);
      };
      poll();
    }
  });
}

export async function runWatch(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: {
      verbose: { type: 'boolean' },
      'no-embed': { type: 'boolean' },
      ...LIMIT_OPTIONS,
      debounce: { type: 'string' },
      'rescan-every': { type: 'string' },
    },
  });
  const { maxFileSize, maxDocumentSize, limits } = parseLimits(values);
  const debounceMs =
    typeof values.debounce === 'string'
      ? wholeNumber(values.debounce, '--debounce', 0, 60_000)
      : DEFAULT_DEBOUNCE_MS;
  const rescanEveryMs =
    typeof values['rescan-every'] === 'string'
      ? wholeNumber(values['rescan-every'], '--rescan-every', 1, 10_080) * 60_000
      : 0;
  const clock = ctx.clock ?? systemClock;
  const home = homeFor(ctx);
  const dbPath = dbPathFor(ctx);

  const already = runningWatcher(home);
  if (already) throw alreadyRunning(home, already);

  const roots: string[] = [];
  for (const input of positionals) roots.push(await resolveRoot(input, ctx.cwd));
  if (positionals.length === 0 && !existsSync(dbPath)) {
    throw new CliError(`nothing is indexed yet. Run: dowse watch <folder>`);
  }

  const store = await openStore(dbPath);
  let lock: ReturnType<typeof acquireLock> | undefined;
  let background: BackgroundEmbedder | undefined;
  let watcher: Watcher | undefined;
  let stopCacheTimer = (): void => {};
  try {
    if (positionals.length === 0) {
      roots.push(...store.listRoots().map((r) => r.path));
      if (roots.length === 0)
        throw new CliError(`nothing is indexed yet. Run: dowse watch <folder>`);
    }
    const folders = [...new Set(roots)];
    lock = acquireLock(home, { pid: process.pid, startedAt: clock.now(), folders });
    if (!lock.ok) throw alreadyRunning(home, lock.holder, lock.file);

    const log = (line: string, kind?: 'warn'): void => {
      (kind === 'warn' ? ctx.stderr : ctx.stdout).write(`${line}\n`);
    };
    const indexOptions = { maxFileSize, maxDocumentSize, limits, excludeAbs: [home], clock };

    // Catch up on whatever changed while nothing was watching, the way `dowse index` would.
    for (const root of folders) {
      if (ctx.signal?.aborted) break;
      ctx.stdout.write(`Indexing ${root}\n`);
      const summary = await indexRoot(store, root, indexOptions);
      for (const line of describeSummary(summary, values.verbose === true))
        ctx.stdout.write(`${line}\n`);
    }

    // The cache file is written after a quiet period, so a burst of changes builds it once.
    let cacheTimer: Timer | null = null;
    const scheduleCache = (delay: number): void => {
      cacheTimer?.cancel();
      cacheTimer = clock.setTimeout(() => {
        cacheTimer = null;
        void refreshVectorCache(ctx, store);
      }, delay);
    };
    stopCacheTimer = () => cacheTimer?.cancel();

    const workers = watchWorkers(ctx);
    let modelKey: string | undefined;
    if (values['no-embed'] !== true) {
      modelKey = chooseModel(undefined, store, providerFor(ctx));
      if (!ctx.signal?.aborted) await embedStage(store, ctx, undefined, workers);
      if (modelKey !== undefined) {
        background = new BackgroundEmbedder(ctx, store, modelKey, clock, log);
      }
    }

    if (!ctx.signal?.aborted) {
      scheduleCache(CACHE_QUIET_MS);
      watcher = new Watcher({
        store,
        roots: folders,
        source: ctx.watchSource ?? fsWatchSource,
        clock,
        index: indexOptions,
        platform: ctx.platform,
        debounceMs,
        rescanEveryMs,
        verbose: values.verbose === true,
        log,
        afterBatch: async () => {
          await background?.embedPending();
          scheduleCache(CACHE_QUIET_MS);
        },
      });
      watcher.start();
      const watched = watcher.watching;
      if (watched.length === 0) throw new CliError('none of the folders can be watched');
      ctx.stdout.write(
        `Watching ${watched.length} ${watched.length === 1 ? 'folder' : 'folders'} (Ctrl+C stops):\n`,
      );
      for (const folder of watched) ctx.stdout.write(`  ${folder}\n`);
      await untilStopped(ctx, clock);
    }
    ctx.stdout.write('Stopping...\n');
    stopCacheTimer();
    await watcher?.stop();
    await background?.close();
    ctx.stdout.write('Stopped.\n');
    return 0;
  } finally {
    stopCacheTimer();
    if (watcher) await watcher.stop();
    await background?.close();
    store.close();
    if (lock?.ok) lock.release();
  }
}

function alreadyRunning(
  home: string,
  holder: { pid: number; startedAt: number; folders: string[] } | null,
  file = lockPath(home),
): CliError {
  const who = holder
    ? `process ${holder.pid}, started ${stamp(holder.startedAt)}, watching ${holder.folders.join(', ') || 'no folders'}`
    : 'another process is starting one';
  return new CliError(
    `a watcher is already running (${who}). Only one can run at a time. ` +
      `If that process is not a dowse watch, delete ${file}.`,
  );
}
