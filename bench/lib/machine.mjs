import { execFileSync } from 'node:child_process';
import { cpus, platform, release, totalmem, arch } from 'node:os';
import path from 'node:path';

export const repoRoot = path.resolve(import.meta.dirname, '..', '..');

/** The commit being measured, or null when git is not available. */
export function commitOf(cwd = repoRoot) {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/** What the numbers were measured on. */
export function describeMachine() {
  return {
    platform: platform(),
    arch: arch(),
    osRelease: release(),
    cpu: cpus()[0]?.model ?? 'unknown',
    logicalCores: cpus().length,
    ramMiB: Math.round(totalmem() / 1048576),
    node: process.version,
    ci: process.env.GITHUB_ACTIONS === 'true',
  };
}
