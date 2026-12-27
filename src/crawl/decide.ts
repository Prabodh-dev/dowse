import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { classifyEntry, type Rules, type WalkSkipReason } from './classify.js';
import { IgnoreStack } from './ignoreStack.js';

/** What should be true of one path of an indexed folder. `relPath` is the path the answer is about. */
export type PathDecision =
  /** Nothing is there (or a part of the path above it is a file). Anything indexed under it goes. */
  | { kind: 'missing'; relPath: string }
  /** The path, or a folder above it, is ignored or in the built-in list. Anything under it goes. */
  | { kind: 'ignored'; relPath: string }
  /** Not indexable (a link, too large, a device, unreadable). `unreadable` keeps what is indexed. */
  | { kind: 'skip'; relPath: string; reason: WalkSkipReason }
  | { kind: 'file'; relPath: string; absPath: string; size: number; mtimeMs: number }
  | { kind: 'dir'; relPath: string; parentStack: IgnoreStack };

/**
 * Per-batch memory, so that many paths in the same folders cost one read of each folder and each
 * ignore file. Make a new one for every batch: nothing in it is ever refreshed.
 */
export class DecisionCache {
  readonly listings = new Map<string, string[] | null>();
  readonly stacks = new Map<string, Promise<IgnoreStack>>();
}

export interface DecideOptions {
  root: string;
  rules: Rules;
  /** Windows and macOS: an event may spell a name differently from the file system. */
  caseInsensitive: boolean;
  cache: DecisionCache;
}

async function listing(options: DecideOptions, absDir: string): Promise<string[] | null> {
  const cache = options.cache.listings;
  if (cache.has(absDir)) return cache.get(absDir) ?? null;
  let names: string[] | null;
  try {
    names = await readdir(absDir);
  } catch {
    names = null;
  }
  cache.set(absDir, names);
  return names;
}

/** The ignore stack that applies to the entries of a folder (its own ignore files included). */
function stackFor(options: DecideOptions, relDir: string): Promise<IgnoreStack> {
  const cache = options.cache.stacks;
  let stack = cache.get(relDir);
  if (!stack) {
    const make = async (): Promise<IgnoreStack> => {
      if (relDir === '') return IgnoreStack.empty().child(options.root, '');
      const cut = relDir.lastIndexOf('/');
      const parent = await stackFor(options, cut === -1 ? '' : relDir.slice(0, cut));
      return parent.child(path.join(options.root, ...relDir.split('/')), relDir);
    };
    stack = make();
    cache.set(relDir, stack);
  }
  return stack;
}

/** The folder's own spelling of `name`, or undefined if it has no such entry. */
function spelledAs(
  names: readonly string[],
  name: string,
  caseInsensitive: boolean,
): string | undefined {
  if (names.includes(name)) return name;
  if (!caseInsensitive) return undefined;
  const fold = (text: string): string => text.normalize('NFC').toLowerCase();
  const wanted = fold(name);
  return names.find((n) => fold(n) === wanted);
}

/**
 * Decides what the index should hold for one path below the root, by looking at the file system
 * and nothing else. This is how the watcher treats an event: the kind of event does not matter,
 * only what is there now.
 *
 * Every folder from the root down is checked with the same classifyEntry the crawler uses, so a
 * file in an ignored folder, below a symbolic link or named like a secret is never indexed because
 * an event mentioned it. `relInput` uses "/" and may differ in case from the real name on Windows
 * and macOS; the answer uses the real spelling.
 */
export async function decidePath(options: DecideOptions, relInput: string): Promise<PathDecision> {
  const parts = relInput.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0) {
    return { kind: 'dir', relPath: '', parentStack: IgnoreStack.empty() };
  }
  let relDir = '';
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    const absDir = relDir === '' ? options.root : path.join(options.root, ...relDir.split('/'));
    const names = await listing(options, absDir);
    const wanted = parts[i] ?? '';
    const name = names ? spelledAs(names, wanted, options.caseInsensitive) : undefined;
    const relPath = relDir === '' ? wanted : `${relDir}/${wanted}`;
    if (name === undefined) return { kind: 'missing', relPath };
    const real = relDir === '' ? name : `${relDir}/${name}`;
    const absPath = path.join(absDir, name);

    let st;
    try {
      st = await lstat(absPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing', relPath: real };
      return { kind: 'skip', relPath: real, reason: 'unreadable' };
    }
    const stack = await stackFor(options, relDir);
    const decision = classifyEntry(options.rules, absPath, real, st, stack);
    switch (decision.kind) {
      case 'ignored':
        return { kind: 'ignored', relPath: real };
      case 'skip':
        return { kind: 'skip', relPath: real, reason: decision.reason };
      case 'file':
        // Something is named below a file: it cannot exist.
        if (!last) return { kind: 'missing', relPath: `${real}/${parts[i + 1] ?? ''}` };
        return {
          kind: 'file',
          relPath: real,
          absPath,
          size: decision.size,
          mtimeMs: decision.mtimeMs,
        };
      case 'dir':
        if (last) return { kind: 'dir', relPath: real, parentStack: stack };
        relDir = real;
        break;
    }
  }
  return { kind: 'missing', relPath: relInput };
}
