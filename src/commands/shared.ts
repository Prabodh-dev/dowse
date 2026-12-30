import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { Context } from '../context.js';
import { DB_FILE_NAME, VECTOR_CACHE_FILE_NAME, dataDir } from '../paths.js';
import { CliError, UsageError } from '../errors.js';
import { closest } from '../cli/suggest.js';
import { runningWatcher } from '../watch/lock.js';
import path from 'node:path';
import { defaultProvider } from '../embed/provider.js';
import type { EmbedderProvider } from '../embed/types.js';

export function homeFor(ctx: Context): string {
  return dataDir({ platform: ctx.platform, env: ctx.env, homedir: ctx.homedir });
}

export function dbPathFor(ctx: Context): string {
  const dir = homeFor(ctx);
  const p = ctx.platform === 'win32' ? path.win32 : path.posix;
  return p.join(dir, DB_FILE_NAME);
}

/** The vector cache file, next to the database. */
export function vectorCachePathFor(ctx: Context): string {
  const p = ctx.platform === 'win32' ? path.win32 : path.posix;
  return p.join(homeFor(ctx), VECTOR_CACHE_FILE_NAME);
}

/** False when DOWSE_VECTOR_CACHE=off. */
export function vectorCacheOn(ctx: Context): boolean {
  return (ctx.env['DOWSE_VECTOR_CACHE'] ?? '').trim().toLowerCase() !== 'off';
}

/** parseArgs that reports bad usage as a UsageError instead of a TypeError. */
export function parse<T extends ParseArgsConfig>(args: string[], config: T) {
  try {
    return parseArgs({ ...config, args, strict: true, allowPositionals: true });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    const unknown = /^Unknown option '([^']+)'/.exec(text);
    if (unknown?.[1]) {
      const flag = unknown[1];
      const known = Object.keys(config.options ?? {}).map((k) => `--${k}`);
      const near = flag.startsWith('--') ? closest(flag, known) : undefined;
      throw new UsageError(`unknown option '${flag}'.${near ? ` Did you mean '${near}'?` : ''}`);
    }
    // parseArgs words its other errors in several lines; keep the first sentence.
    throw new UsageError(text.split('. To specify')[0] ?? text);
  }
}

/** Removes terminal control characters so file contents cannot rewrite the screen. */
export function printable(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function providerFor(ctx: Context): EmbedderProvider {
  return ctx.embedders ?? defaultProvider(homeFor(ctx));
}

/**
 * `dowse index` and `dowse forget` change the index, and so does a running watcher. Two writers
 * would also embed the same chunks twice and could remove chunks the other is embedding, so
 * these commands refuse to run next to a watcher instead of waiting for it.
 */
export function assertNoWatcher(ctx: Context, what: string): void {
  const watcher = runningWatcher(homeFor(ctx));
  if (!watcher) return;
  throw new CliError(
    `a watcher is running (process ${watcher.pid}) and keeps the index current, so dowse ${what} cannot run now. ` +
      `Stop the watcher first (Ctrl+C in its terminal), run the command, and start 'dowse watch' again. ` +
      `It is watching: ${watcher.folders.join(', ') || 'no folders'}`,
  );
}
