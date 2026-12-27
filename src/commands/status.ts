import { statSync } from 'node:fs';
import { UsageError } from '../errors.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import { runningWatcher } from '../watch/lock.js';
import { stamp } from '../watch/watcher.js';
import { dbPathFor, formatBytes, homeFor, parse } from './shared.js';

export async function runStatus(args: string[], ctx: Context): Promise<number> {
  const { positionals } = parse(args, { options: {} });
  if (positionals.length > 0) throw new UsageError('usage: dowse status');

  const dbPath = dbPathFor(ctx);
  let exists = true;
  try {
    statSync(dbPath);
  } catch {
    exists = false;
  }
  const watcher = runningWatcher(homeFor(ctx));
  const rows: [string, string][] = [
    ['Data folder', homeFor(ctx)],
    ['Database', dbPath],
    [
      'Watcher',
      watcher
        ? `running (process ${watcher.pid}, since ${stamp(watcher.startedAt)})`
        : 'not running',
    ],
  ];
  const lines = (): void => {
    const width = Math.max(...rows.map(([k]) => k.length)) + 2;
    for (const [k, v] of rows) ctx.stdout.write(`${`${k}:`.padEnd(width)}${v}\n`);
  };

  if (!exists) {
    // Do not create anything just to report that nothing is there.
    rows.push(['Indexed', 'nothing yet (run: dowse index <folder>)'], ['Node.js', process.version]);
    lines();
    return 0;
  }

  const store = await openStore(dbPath);
  try {
    const s = store.stats();
    const when = (t: number | null): string => (t === null ? 'never' : new Date(t).toISOString());
    rows.push(
      ['Database size', formatBytes(s.dbBytes)],
      ['Schema version', String(s.schemaVersion)],
      ['Folders', String(s.roots)],
      ['Files', String(s.files)],
      ['Chunks', String(s.chunks)],
      [
        'Embedding model',
        s.indexModel
          ? `${s.indexModel.modelId} (${s.indexModel.dtype}, ${s.indexModel.dim} dimensions)`
          : 'none yet',
      ],
      ['Embedded chunks', `${s.embedded} of ${s.chunks}`],
      ['Missing embeddings', String(s.missing)],
      ['Last indexed', when(s.lastIndexedAt)],
      ['Node.js', process.version],
    );
    lines();
    if (watcher) {
      ctx.stdout.write('\nWatched folders:\n');
      for (const folder of watcher.folders) ctx.stdout.write(`  ${folder}\n`);
    }
    const roots = store.listRoots();
    if (roots.length > 0) {
      ctx.stdout.write('\nIndexed folders:\n');
      for (const r of roots) {
        ctx.stdout.write(`  ${r.path}  (last indexed ${when(r.lastIndexedAt)})\n`);
      }
    }
    return 0;
  } finally {
    store.close();
  }
}
