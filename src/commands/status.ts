import { statSync } from 'node:fs';
import { UsageError } from '../errors.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import { dbPathFor, homeFor, parse } from './shared.js';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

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
  const rows: [string, string][] = [
    ['Data folder', homeFor(ctx)],
    ['Database', dbPath],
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
      ['Last indexed', when(s.lastIndexedAt)],
      ['Node.js', process.version],
    );
    lines();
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
