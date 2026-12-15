import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const cli = resolve(root, 'dist', 'cli.js');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  version: string;
};

function run(...args: string[]): string {
  return execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

describe('built CLI', () => {
  it('has been built', () => {
    expect(existsSync(cli), 'dist/cli.js is missing; run `pnpm build` first').toBe(true);
  });

  it('prints the package version for --version', () => {
    expect(run('--version').trim()).toBe(pkg.version);
  });

  it('prints usage for --help', () => {
    const out = run('--help');
    expect(out).toContain('Usage:');
    expect(out).toContain('--version');
  });

  it('rejects unknown arguments with exit code 2', () => {
    const res = spawnSync(process.execPath, [cli, '--nope'], { encoding: 'utf8' });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('unknown argument');
  });
});
