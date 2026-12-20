import { describe, expect, it } from 'vitest';
import {
  checkNodeVersion,
  compareVersions,
  minimumFromRange,
  parseVersion,
} from '../src/nodeVersion.js';
import { readPackage } from '../src/pkg.js';

describe('nodeVersion', () => {
  it('parses versions with and without a leading v', () => {
    expect(parseVersion('v22.16.0')).toEqual([22, 16, 0]);
    expect(parseVersion('22.5.1')).toEqual([22, 5, 1]);
    expect(parseVersion('24')).toEqual([24, 0, 0]);
    expect(parseVersion('nonsense')).toBeNull();
  });

  it('compares numerically, not as text', () => {
    expect(compareVersions([22, 16, 0], [22, 16, 0])).toBe(0);
    expect(compareVersions([22, 9, 0], [22, 16, 0])).toBe(-1);
    expect(compareVersions([22, 16, 1], [22, 16, 0])).toBe(1);
    expect(compareVersions([24, 0, 0], [22, 99, 99])).toBe(1);
    expect(compareVersions([22, 15, 99], [22, 16, 0])).toBe(-1);
  });

  it('reads the minimum from an engines range', () => {
    expect(minimumFromRange('>=22.16.0')).toEqual([22, 16, 0]);
    expect(minimumFromRange(' >= 22 ')).toEqual([22, 0, 0]);
    expect(minimumFromRange('^22')).toBeNull();
  });

  it('accepts supported versions', () => {
    for (const v of ['22.16.0', '22.23.5', '24.1.0', '26.0.0']) {
      expect(checkNodeVersion(v, '>=22.16.0').ok, v).toBe(true);
    }
  });

  it('rejects older versions and names both versions in the message', () => {
    for (const v of ['22.15.9', '22.5.1', '20.11.0', '18.0.0']) {
      const check = checkNodeVersion(v, '>=22.16.0');
      expect(check.ok, v).toBe(false);
      expect(check.message).toContain(v);
      expect(check.message).toContain('22.16.0');
    }
  });

  it('matches the engines field in package.json', () => {
    const range = readPackage().engines.node;
    expect(minimumFromRange(range)).not.toBeNull();
    expect(checkNodeVersion(process.versions.node, range).ok).toBe(true);
  });
});
