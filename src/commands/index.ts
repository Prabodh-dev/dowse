import { UsageError } from '../errors.js';
import { DEFAULT_MAX_FILE_SIZE, indexRoot, resolveRoot, type IndexSummary } from '../indexer.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import { dbPathFor, homeFor, parse } from './shared.js';

export const INDEX_USAGE = 'dowse index [--max-file-size <size>] <folder>...';

/** "500k", "2m", "1048576" -> bytes. */
export function parseSize(text: string): number {
  const match = /^(\d+)\s*(k|kb|kib|m|mb|mib|g|gb|gib)?$/i.exec(text.trim());
  if (!match?.[1]) throw new UsageError(`invalid size '${text}' (try 500k or 2m)`);
  const unit = (match[2] ?? '').toLowerCase()[0];
  const factor = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? 1024 ** 3 : 1;
  const bytes = Number(match[1]) * factor;
  if (bytes <= 0) throw new UsageError(`invalid size '${text}'`);
  return bytes;
}

const SKIP_LABELS: Record<string, string> = {
  symlink: 'symlink',
  tooLarge: 'too large',
  unreadable: 'unreadable',
  unsupported: 'unsupported type',
  binary: 'binary',
  invalidUtf8: 'not valid UTF-8',
};

export function describeSummary(s: IndexSummary): string[] {
  const lines = [
    `  added ${s.added}, updated ${s.updated}, unchanged ${s.unchanged}, removed ${s.removed}`,
  ];
  const skipped = Object.entries(s.skipped);
  if (skipped.length > 0) {
    const total = skipped.reduce((sum, [, n]) => sum + n, 0);
    const parts = skipped.map(([reason, n]) => `${SKIP_LABELS[reason] ?? reason} ${n}`);
    lines.push(`  skipped ${total}: ${parts.join(', ')}`);
  }
  return lines;
}

export async function runIndex(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: { 'max-file-size': { type: 'string' } },
  });
  if (positionals.length === 0) throw new UsageError(`usage: ${INDEX_USAGE}`);
  const maxFileSize =
    typeof values['max-file-size'] === 'string'
      ? parseSize(values['max-file-size'])
      : DEFAULT_MAX_FILE_SIZE;

  const roots: string[] = [];
  for (const input of positionals) roots.push(await resolveRoot(input, ctx.cwd));

  const store = await openStore(dbPathFor(ctx));
  try {
    for (const root of new Set(roots)) {
      ctx.stdout.write(`Indexing ${root}\n`);
      const summary = await indexRoot(store, root, {
        maxFileSize,
        excludeAbs: [homeFor(ctx)],
        onProgress: (n) => {
          if (ctx.stdoutIsTTY) ctx.stderr.write(`\r  ${n} entries scanned`);
        },
      });
      if (ctx.stdoutIsTTY) ctx.stderr.write('\r\u001b[K');
      for (const line of describeSummary(summary)) ctx.stdout.write(`${line}\n`);
      ctx.stdout.write(`  done in ${(summary.millis / 1000).toFixed(2)} s\n`);
    }
    const stats = store.stats();
    ctx.stdout.write(`Index now holds ${stats.files} files in ${stats.chunks} chunks.\n`);
  } finally {
    store.close();
  }
  return 0;
}
