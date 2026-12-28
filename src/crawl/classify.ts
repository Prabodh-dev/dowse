import type { Stats } from 'node:fs';
import { documentKind } from '../extract/kinds.js';
import type { PathFilter } from './defaults.js';
import type { IgnoreStack } from './ignoreStack.js';

export type WalkSkipReason = 'symlink' | 'tooLarge' | 'unreadable' | 'unsupported';

/** What the crawler does with one directory entry. */
export type EntryDecision =
  | { kind: 'ignored' }
  | { kind: 'dir' }
  | { kind: 'file'; size: number; mtimeMs: number }
  | { kind: 'skip'; reason: WalkSkipReason };

/** The rules that do not depend on where an entry is. */
export interface Rules {
  isDefaultIgnored: PathFilter;
  /** Absolute paths that are never entered (dowse's own data folder). */
  excluded: ReadonlySet<string>;
  maxFileSize: number;
  /** The cap for PDF and Word files, which are usually larger than text. Defaults to maxFileSize. */
  maxDocumentSize?: number;
}

/**
 * The one place that decides what happens to a directory entry. The crawler calls it for every
 * entry it meets, and the watcher calls it for every path an event names, so the two cannot
 * disagree. `st` must come from lstat (a symbolic link is described, not followed), and `stack`
 * is the ignore stack of the folder the entry is in.
 *
 * Order: the data folder, the built-in ignore list (secrets included), .gitignore and
 * .dowseignore, then symbolic links, folders, files over the size cap, and other kinds of entry.
 */
export function classifyEntry(
  rules: Rules,
  absPath: string,
  relPath: string,
  st: Stats,
  stack: IgnoreStack,
): EntryDecision {
  if (rules.excluded.has(absPath)) return { kind: 'ignored' };
  const isDir = st.isDirectory();
  if (rules.isDefaultIgnored(relPath, isDir) || stack.isIgnored(relPath, isDir)) {
    return { kind: 'ignored' };
  }
  if (st.isSymbolicLink()) return { kind: 'skip', reason: 'symlink' };
  if (isDir) return { kind: 'dir' };
  if (st.isFile()) {
    const cap = documentKind(relPath)
      ? (rules.maxDocumentSize ?? rules.maxFileSize)
      : rules.maxFileSize;
    return st.size > cap
      ? { kind: 'skip', reason: 'tooLarge' }
      : { kind: 'file', size: st.size, mtimeMs: st.mtimeMs };
  }
  // Sockets, pipes, devices.
  return { kind: 'skip', reason: 'unsupported' };
}
