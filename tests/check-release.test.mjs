import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tagProblem } from '../scripts/check-release.mjs';

const root = path.join(import.meta.dirname, '..');
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const script = path.join(root, 'scripts', 'check-release.mjs');

describe('tagProblem', () => {
  it('accepts exactly v plus the version', () => {
    expect(tagProblem('v0.1.0', '0.1.0')).toBeNull();
    expect(tagProblem('v1.2.3-rc.1', '1.2.3-rc.1')).toBeNull();
  });

  it('refuses everything else', () => {
    for (const tag of [
      '0.1.0',
      'v0.1.1',
      'v0.1',
      'V0.1.0',
      'v0.1.0 ',
      'release-v0.1.0',
      'v0.1.0-rc.1',
    ]) {
      expect(tagProblem(tag, '0.1.0'), tag).toMatch(/must be exactly 'v0.1.0'/);
    }
  });

  it('refuses a missing tag or version', () => {
    expect(tagProblem('', '0.1.0')).toMatch(/no tag/);
    expect(tagProblem(undefined, '0.1.0')).toMatch(/no tag/);
    expect(tagProblem('v0.1.0', '')).toMatch(/no version/);
  });
});

describe('the script', () => {
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REF_NAME: '', ...env },
    });

  it('passes for the tag of the current version, given as an argument or in GITHUB_REF_NAME', () => {
    expect(run([`v${version}`]).status).toBe(0);
    expect(run([], { GITHUB_REF_NAME: `v${version}` }).status).toBe(0);
  });

  it('fails for another tag and for none', () => {
    const wrong = run(['v9.9.9']);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain('check-release');
    expect(run([]).status).toBe(1);
  });
});
