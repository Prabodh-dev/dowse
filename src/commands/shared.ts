import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { Context } from '../context.js';
import { DB_FILE_NAME, dataDir } from '../paths.js';
import { UsageError } from '../errors.js';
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

/** parseArgs that reports bad usage as a UsageError instead of a TypeError. */
export function parse<T extends ParseArgsConfig>(args: string[], config: T) {
  try {
    return parseArgs({ ...config, args, strict: true, allowPositionals: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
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
