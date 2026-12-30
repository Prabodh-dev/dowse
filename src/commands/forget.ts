import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { CliError, UsageError } from '../errors.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import { assertNoWatcher, dbPathFor, parse, vectorCachePathFor } from './shared.js';
import { statSync } from 'node:fs';

async function removeVectorCache(file: string): Promise<void> {
  const { removeCache } = await import('../vector/cache.js');
  removeCache(file);
}

export const FORGET_USAGE = 'dowse forget <folder> | dowse forget --all [--yes]';

export async function runForget(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: { all: { type: 'boolean' }, yes: { type: 'boolean' } },
  });
  const all = values.all === true;
  if (all === positionals.length > 0) throw new UsageError(`usage: ${FORGET_USAGE}`);
  if (values.yes === true && !all) throw new UsageError('--yes only goes with --all');
  assertNoWatcher(ctx, 'forget');

  const dbPath = dbPathFor(ctx);
  try {
    statSync(dbPath);
  } catch {
    ctx.stdout.write('Nothing is indexed, so there is nothing to forget.\n');
    return 0;
  }

  if (all && values.yes !== true) {
    if (!ctx.stdinIsTTY) {
      throw new UsageError(
        'refusing to remove everything without confirmation: run it in a terminal or add --yes',
      );
    }
    const ok = await ctx.confirm('Remove every indexed folder from the dowse index? [y/N] ');
    if (!ok) {
      ctx.stdout.write('Nothing was removed.\n');
      return 0;
    }
  }

  const store = await openStore(dbPath);
  const cacheFile = vectorCachePathFor(ctx);
  try {
    if (all) {
      const roots = store.listRoots().length;
      const removed = store.removeAll();
      await removeVectorCache(cacheFile);
      ctx.stdout.write(
        `Removed ${roots} folders (${removed.files} files, ${removed.chunks} chunks) from the index.\n`,
      );
      return 0;
    }
    const input = positionals[0] ?? '';
    let target = path.resolve(ctx.cwd, input);
    try {
      target = await realpath(target); // matches how the folder was stored when it was indexed
    } catch {
      // The folder may be gone already; fall back to the path as typed.
    }
    const root = store.findRoot(target);
    if (!root) {
      const known = store.listRoots().map((r) => `  ${r.path}`);
      throw new CliError(
        `'${input}' is not an indexed folder.${known.length > 0 ? `\nIndexed folders:\n${known.join('\n')}` : ''}`,
      );
    }
    const removed = store.removeRoot(root.id);
    await removeVectorCache(cacheFile);
    ctx.stdout.write(
      `Removed ${root.path} (${removed.files} files, ${removed.chunks} chunks) from the index.\n`,
    );
    return 0;
  } finally {
    store.close();
  }
}
