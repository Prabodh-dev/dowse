import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(import.meta.dirname, '..');

type DepMap = Record<string, string>;
interface Manifest {
  dependencies?: DepMap;
  devDependencies?: DepMap;
  optionalDependencies?: DepMap;
}
interface Lockfile {
  importers: Record<
    string,
    Record<
      'dependencies' | 'devDependencies' | 'optionalDependencies',
      Record<string, { specifier: string }> | undefined
    >
  >;
}

const groups = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

describe('pnpm-lock.yaml', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as Manifest;
  const lock = parse(readFileSync(resolve(root, 'pnpm-lock.yaml'), 'utf8')) as Lockfile;
  const importer = lock.importers['.'];

  it('has an entry for the root package', () => {
    expect(importer).toBeDefined();
  });

  for (const group of groups) {
    it(`matches package.json ${group}`, () => {
      const wanted = manifest[group] ?? {};
      const locked: DepMap = {};
      for (const [name, entry] of Object.entries(importer?.[group] ?? {})) {
        locked[name] = entry.specifier;
      }
      expect(locked).toEqual(wanted);
    });
  }
});
