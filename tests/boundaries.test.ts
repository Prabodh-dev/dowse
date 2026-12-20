import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const srcDir = join(import.meta.dirname, '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(full) : [full];
  });
}

describe('module boundaries', () => {
  it('imports the SQLite binding from exactly one file', () => {
    const users = sourceFiles(srcDir)
      .filter((file) => file.endsWith('.ts'))
      .filter((file) =>
        /from 'better-sqlite3'|import\('better-sqlite3'\)/.test(readFileSync(file, 'utf8')),
      )
      .map((file) => relative(srcDir, file).split('\\').join('/'));
    expect(users).toEqual(['store/sqlite.ts']);
  });
});
