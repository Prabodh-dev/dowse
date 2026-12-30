import { workerCount } from '../embed/pool.js';
import type { Embedder, EmbedderProvider } from '../embed/types.js';
import { embedMissing, modelOf } from '../embedding.js';
import { UsageError } from '../errors.js';
import { DEFAULT_MODEL, MODEL_KEYS, isModelKey } from '../model/manifest.js';
import { notInstalledMessage } from '../embed/provider.js';
import type { Store } from '../store/types.js';
import { indexRoot, resolveRoot, type IndexSummary } from '../indexer.js';
import { LIMIT_OPTIONS, parseLimits } from './limits.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import {
  assertNoWatcher,
  dbPathFor,
  homeFor,
  parse,
  printable,
  providerFor,
  vectorCacheOn,
  vectorCachePathFor,
} from './shared.js';

export const INDEX_USAGE =
  'dowse index [--max-file-size <size>] [--max-pages <n>] [--doc-timeout <seconds>] [--no-embed] [--model <name>] [--verbose] <folder>...';

/** Skips of files that were never going to be indexed; they are not worth a hint. */
const PLAIN_SKIPS = new Set(['symlink', 'unsupported', 'binary']);

const SKIP_LABELS: Record<string, string> = {
  symlink: 'symlink',
  tooLarge: 'too large',
  unreadable: 'unreadable',
  unsupported: 'unsupported type',
  binary: 'binary',
  invalidUtf8: 'not valid UTF-8',
  scanned: 'no text layer (scanned)',
  noText: 'no text',
  passwordProtected: 'password protected',
  corrupt: 'corrupt or incomplete',
  tooManyPages: 'too many pages',
  tooBigWhenUnpacked: 'too large when unpacked',
  timedOut: 'timed out',
};

export function skipLabel(reason: string): string {
  return SKIP_LABELS[reason] ?? reason;
}

export function describeSummary(s: IndexSummary, verbose = false): string[] {
  const lines = [
    ...(s.rechunked
      ? [
          '  the chunk settings changed, so every file was read again',
          '  (its passages are cut anew, so their embeddings are made again)',
        ]
      : []),
    `  added ${s.added}, updated ${s.updated}, unchanged ${s.unchanged}, removed ${s.removed}`,
  ];
  const skipped = Object.entries(s.skipped);
  if (skipped.length > 0) {
    const total = skipped.reduce((sum, [, n]) => sum + n, 0);
    const parts = skipped.map(([reason, n]) => `${SKIP_LABELS[reason] ?? reason} ${n}`);
    lines.push(`  skipped ${total}: ${parts.join(', ')}`);
    if (verbose) {
      for (const file of s.skippedFiles) {
        lines.push(`    ${printable(file.relPath)}  (${skipLabel(file.reason)})`);
      }
    } else if (skipped.some(([reason]) => !PLAIN_SKIPS.has(reason))) {
      lines.push('  (run again with --verbose to list the skipped files)');
    }
  }
  return lines;
}

/**
 * Decides which installed model to embed with, or undefined to skip embedding.
 * An explicit --model wins. Otherwise the index keeps using the model it already has (it is
 * never switched silently), then the default model, then the only installed one.
 */
export function chooseModel(
  requested: string | undefined,
  store: Store,
  provider: EmbedderProvider,
): string | undefined {
  if (requested !== undefined) {
    if (!isModelKey(requested)) {
      throw new UsageError(`unknown model '${requested}' (choose ${MODEL_KEYS.join(' or ')})`);
    }
    if (!provider.isInstalled(requested)) throw new UsageError(notInstalledMessage(requested));
    return requested;
  }
  const current = store.getIndexModel();
  if (current) return provider.isInstalled(current.modelId) ? current.modelId : undefined;
  if (provider.isInstalled(DEFAULT_MODEL)) return DEFAULT_MODEL;
  return MODEL_KEYS.find((key) => provider.isInstalled(key));
}

function eta(done: number, total: number, rate: number): string {
  if (rate <= 0) return '';
  const seconds = Math.ceil((total - done) / rate);
  return seconds > 0 ? `, about ${seconds} s left` : '';
}

/**
 * Writes the vector cache file when the index has vectors. Called after everything is committed
 * (never inside a transaction), and never fails the command: a cache that cannot be written is
 * only a search that reads from SQLite.
 */
export async function refreshVectorCache(ctx: Context, store: Store): Promise<void> {
  if (!vectorCacheOn(ctx)) return;
  try {
    const model = store.getIndexModel();
    if (!model) return;
    const { buildVectorCache } = await import('../vector/cache.js');
    const debug =
      (ctx.env['DOWSE_DEBUG'] ?? '') !== ''
        ? (line: string) => void ctx.stderr.write(`${line}\n`)
        : undefined;
    await buildVectorCache(store, model, vectorCachePathFor(ctx), debug);
  } catch {
    // not an error
  }
}

/** Returns an exit code: 0, or 130 if Ctrl+C stopped the embedding. */
export async function embedStage(
  store: Store,
  ctx: Context,
  requested: string | undefined,
  workerOverride?: number,
): Promise<number> {
  const provider = providerFor(ctx);
  const key = chooseModel(requested, store, provider);
  const before = store.stats();
  if (key === undefined) {
    const current = store.getIndexModel();
    if (current) {
      ctx.stdout.write(
        `Not embedding: the index uses '${current.modelId}', which is not installed. ` +
          `Run: dowse model download --model ${current.modelId}\n`,
      );
    } else if (before.chunks > 0) {
      ctx.stdout.write(
        'No embedding model is installed, so only keyword search works. ' +
          'For semantic search run: dowse model download\n',
      );
    }
    return 0;
  }
  if (before.chunks === 0) return 0;

  let embedder: Embedder | undefined;
  try {
    const workers = workerOverride ?? workerCount(ctx.env);
    embedder = await provider.open(key, { workers });
    const model = modelOf(embedder);
    const previous = store.getIndexModel();
    const cleared = store.useIndexModel(model);
    if (previous && cleared > 0) {
      ctx.stdout.write(
        `The index used '${previous.modelId}'. Switching to '${model.modelId}': ` +
          `all ${before.chunks} chunks will be embedded again.\n`,
      );
    }
    const missing = store.stats().missing;
    if (missing === 0) {
      ctx.stdout.write(`All ${before.chunks} chunks already have embeddings (${model.modelId}).\n`);
      return 0;
    }
    ctx.stdout.write(`Embedding ${missing} chunks with ${model.modelId} (${model.dtype})\n`);
    let lastPrinted = 0;
    let lastLineAt = Date.now();
    const result = await embedMissing(store, embedder, {
      signal: ctx.signal,
      onProgress: ({ done, total, rate }) => {
        const line = `  embedded ${done}/${total} chunks${eta(done, total, rate)}`;
        if (ctx.stdoutIsTTY) {
          ctx.stderr.write(`\r${line}\u001b[K`);
          return;
        }
        // Piped output gets whole lines, at most one every few seconds.
        if (done < total && Date.now() - lastLineAt < 5000) return;
        if (done === lastPrinted) return;
        lastPrinted = done;
        lastLineAt = Date.now();
        if (done < total) ctx.stdout.write(`${line}\n`);
      },
    });
    if (ctx.stdoutIsTTY) ctx.stderr.write('\r\u001b[K');
    const seconds = result.millis / 1000;
    const rate = seconds > 0 ? result.embedded / seconds : 0;
    if (result.interrupted) {
      ctx.stdout.write(
        `Interrupted after ${result.embedded} of ${missing} chunks. ` +
          'Run dowse index again to continue where it stopped.\n',
      );
      return 130;
    }
    ctx.stdout.write(
      `  embedded ${result.embedded} chunks in ${seconds.toFixed(1)} s (${rate.toFixed(1)} chunks/s)\n`,
    );
    return 0;
  } finally {
    await embedder?.close();
  }
}

export async function runIndex(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: {
      ...LIMIT_OPTIONS,
      'no-embed': { type: 'boolean' },
      model: { type: 'string' },
      verbose: { type: 'boolean' },
    },
  });
  if (values['no-embed'] === true && values.model !== undefined) {
    throw new UsageError('--no-embed and --model cannot be used together');
  }
  if (positionals.length === 0) throw new UsageError(`usage: ${INDEX_USAGE}`);
  assertNoWatcher(ctx, 'index');
  const { maxFileSize, maxDocumentSize, limits } = parseLimits(values);

  const roots: string[] = [];
  for (const input of positionals) roots.push(await resolveRoot(input, ctx.cwd));

  const store = await openStore(dbPathFor(ctx));
  try {
    let lastScanLine = Date.now();
    for (const root of new Set(roots)) {
      ctx.stdout.write(`Indexing ${root}\n`);
      const summary = await indexRoot(store, root, {
        maxFileSize,
        maxDocumentSize,
        limits,
        excludeAbs: [homeFor(ctx)],
        ...(ctx.clock ? { clock: ctx.clock } : {}),
        onProgress: (n) => {
          if (ctx.stdoutIsTTY) ctx.stderr.write(`\r  ${n} entries scanned`);
          else if (Date.now() - lastScanLine >= 5000) {
            lastScanLine = Date.now();
            ctx.stdout.write(`  ${n} entries scanned\n`);
          }
        },
      });
      if (ctx.stdoutIsTTY) ctx.stderr.write('\r\u001b[K');
      for (const line of describeSummary(summary, values.verbose === true))
        ctx.stdout.write(`${line}\n`);
      ctx.stdout.write(`  done in ${(summary.millis / 1000).toFixed(2)} s\n`);
    }
    const stats = store.stats();
    ctx.stdout.write(`Index now holds ${stats.files} files in ${stats.chunks} chunks.\n`);
    if (values['no-embed'] !== true) {
      const code = await embedStage(
        store,
        ctx,
        typeof values.model === 'string' ? values.model : undefined,
      );
      if (code !== 0) return code;
    }
    await refreshVectorCache(ctx, store);
  } finally {
    store.close();
  }
  return 0;
}
