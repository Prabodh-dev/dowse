import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createDefaultFilter } from './defaults.js';
import { IgnoreStack } from './ignoreStack.js';

export type WalkSkipReason = 'symlink' | 'tooLarge' | 'unreadable' | 'unsupported';

export type WalkEvent =
  | { kind: 'file'; absPath: string; relPath: string; size: number; mtimeMs: number }
  | { kind: 'skip'; reason: WalkSkipReason; relPath: string };

export interface WalkOptions {
  /** The indexed folder. Should already be a real path. */
  root: string;
  maxFileSize: number;
  /** Absolute paths that are never entered (dowse's own data folder). */
  excludeAbs?: readonly string[];
}

/**
 * Walks a folder depth first, in name order, yielding the files that may be indexed.
 *
 * Applies, in this order: the built-in ignore list, then .gitignore and .dowseignore files
 * (nested ones too). Symlinks are never followed (a link can point anywhere, including at a
 * secret), and a folder is entered at most once by its real path, which also stops loops
 * through Windows junctions. Unreadable folders and files are reported, not fatal.
 */
export async function* walk(options: WalkOptions): AsyncGenerator<WalkEvent> {
  const isDefaultIgnored = createDefaultFilter();
  const excluded = new Set((options.excludeAbs ?? []).map((p) => path.resolve(p)));
  const visited = new Set<string>();

  async function* visit(
    absDir: string,
    relDir: string,
    parentStack: IgnoreStack,
  ): AsyncGenerator<WalkEvent> {
    let real: string;
    try {
      real = await realpath(absDir);
    } catch {
      yield { kind: 'skip', reason: 'unreadable', relPath: relDir };
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);

    let names: string[];
    try {
      names = await readdir(absDir);
    } catch {
      yield { kind: 'skip', reason: 'unreadable', relPath: relDir };
      return;
    }
    names.sort();
    const stack = await parentStack.child(absDir, relDir);

    for (const name of names) {
      const absPath = path.join(absDir, name);
      const relPath = relDir === '' ? name : `${relDir}/${name}`;
      if (excluded.has(absPath)) continue;

      let st;
      try {
        st = await lstat(absPath);
      } catch {
        yield { kind: 'skip', reason: 'unreadable', relPath };
        continue;
      }
      const isDir = st.isDirectory();
      if (isDefaultIgnored(relPath, isDir) || stack.isIgnored(relPath, isDir)) continue;

      if (st.isSymbolicLink()) {
        yield { kind: 'skip', reason: 'symlink', relPath };
      } else if (isDir) {
        yield* visit(absPath, relPath, stack);
      } else if (st.isFile()) {
        if (st.size > options.maxFileSize) {
          yield { kind: 'skip', reason: 'tooLarge', relPath };
        } else {
          yield { kind: 'file', absPath, relPath, size: st.size, mtimeMs: st.mtimeMs };
        }
      } else {
        // Sockets, pipes, devices.
        yield { kind: 'skip', reason: 'unsupported', relPath };
      }
    }
  }

  yield* visit(options.root, '', IgnoreStack.empty());
}
