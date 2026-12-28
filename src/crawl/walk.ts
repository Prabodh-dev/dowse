import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { classifyEntry, type Rules, type WalkSkipReason } from './classify.js';
import { createDefaultFilter } from './defaults.js';
import { IgnoreStack } from './ignoreStack.js';

export type { WalkSkipReason };

export type WalkEvent =
  | { kind: 'file'; absPath: string; relPath: string; size: number; mtimeMs: number }
  | { kind: 'skip'; reason: WalkSkipReason; relPath: string };

export interface WalkOptions {
  /** The indexed folder. Should already be a real path. */
  root: string;
  maxFileSize: number;
  maxDocumentSize?: number;
  /** Absolute paths that are never entered (dowse's own data folder). */
  excludeAbs?: readonly string[];
  /**
   * Walk only one folder of the root. `relDir` is its path below the root, and `parentStack` the
   * ignore stack of the folder that contains it (see decidePath in decide.ts).
   */
  start?: { relDir: string; parentStack: IgnoreStack };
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
  const rules: Rules = {
    isDefaultIgnored: createDefaultFilter(),
    excluded: new Set((options.excludeAbs ?? []).map((p) => path.resolve(p))),
    maxFileSize: options.maxFileSize,
    ...(options.maxDocumentSize === undefined ? {} : { maxDocumentSize: options.maxDocumentSize }),
  };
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
      if (rules.excluded.has(absPath)) continue;

      let st;
      try {
        st = await lstat(absPath);
      } catch {
        yield { kind: 'skip', reason: 'unreadable', relPath };
        continue;
      }
      const decision = classifyEntry(rules, absPath, relPath, st, stack);
      switch (decision.kind) {
        case 'ignored':
          break;
        case 'skip':
          yield { kind: 'skip', reason: decision.reason, relPath };
          break;
        case 'dir':
          yield* visit(absPath, relPath, stack);
          break;
        case 'file':
          yield {
            kind: 'file',
            absPath,
            relPath,
            size: decision.size,
            mtimeMs: decision.mtimeMs,
          };
          break;
      }
    }
  }

  const start = options.start;
  if (start && start.relDir !== '') {
    yield* visit(
      path.join(options.root, ...start.relDir.split('/')),
      start.relDir,
      start.parentStack,
    );
  } else {
    yield* visit(options.root, '', IgnoreStack.empty());
  }
}
