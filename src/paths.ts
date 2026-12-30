import path from 'node:path';

export interface PathEnv {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  homedir: string;
}

/**
 * Where dowse keeps its data. DOWSE_HOME wins on every platform. Otherwise:
 * Linux $XDG_DATA_HOME or ~/.local/share, macOS ~/Library/Application Support,
 * Windows %LOCALAPPDATA%. The platform is injected so each branch can be tested anywhere.
 */
export function dataDir({ platform, env, homedir }: PathEnv): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const override = env['DOWSE_HOME'];
  if (override !== undefined && override !== '') {
    return p.resolve(override);
  }
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'];
    const base = local !== undefined && local !== '' ? local : p.join(homedir, 'AppData', 'Local');
    return p.join(base, 'dowse');
  }
  if (platform === 'darwin') {
    return p.join(homedir, 'Library', 'Application Support', 'dowse');
  }
  const xdg = env['XDG_DATA_HOME'];
  // The XDG spec says relative values must be ignored.
  const base = xdg !== undefined && p.isAbsolute(xdg) ? xdg : p.join(homedir, '.local', 'share');
  return p.join(base, 'dowse');
}

export const DB_FILE_NAME = 'dowse.db';
export const VECTOR_CACHE_FILE_NAME = 'vectors.cache';
