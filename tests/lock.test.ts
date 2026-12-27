import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireLock,
  lockPath,
  processIsAlive,
  readLock,
  runningWatcher,
} from '../src/watch/lock.js';
import { cleanupTempDirs, tempDir } from './helpers.js';

let home: string;
beforeEach(() => {
  home = tempDir('dowse-lock-');
});
afterEach(cleanupTempDirs);

/** The id of a process that has just finished, so nothing is running under it. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
  return Number(child.stdout.toString());
}

const info = (pid = process.pid) => ({ pid, startedAt: 1_700_000_000_000, folders: ['/a', '/b'] });

describe('the watcher lock', () => {
  it('is created with the process id, the start time and the folders, and removed on release', () => {
    const lock = acquireLock(home, info());
    expect(lock.ok).toBe(true);
    expect(JSON.parse(readFileSync(lockPath(home), 'utf8'))).toEqual(info());
    expect(runningWatcher(home)).toEqual(info());
    if (lock.ok) lock.release();
    expect(existsSync(lockPath(home))).toBe(false);
    expect(runningWatcher(home)).toBeNull();
  });

  it('refuses while a live process holds it, and leaves it alone', () => {
    const first = acquireLock(home, info());
    const second = acquireLock(home, { ...info(), startedAt: 5 });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.holder?.pid).toBe(process.pid);
      expect(second.file).toBe(lockPath(home));
    }
    expect(readLock(home)).toEqual(info());
    if (first.ok) first.release();
  });

  it('takes over a lock whose process is no longer running', () => {
    const dead = deadPid();
    expect(processIsAlive(dead)).toBe(false);
    writeFileSync(lockPath(home), JSON.stringify(info(dead)));
    expect(runningWatcher(home)).toBeNull(); // stale: not a running watcher
    const lock = acquireLock(home, info());
    expect(lock.ok).toBe(true);
    expect(readLock(home)).toEqual(info());
    if (lock.ok) lock.release();
  });

  it('release never removes a lock that is not its own', () => {
    const mine = acquireLock(home, info());
    // Somebody else's lock takes its place (as after a manual delete and a new start).
    writeFileSync(lockPath(home), JSON.stringify({ ...info(), startedAt: 42 }));
    if (mine.ok) mine.release();
    expect(readLock(home)?.startedAt).toBe(42);
  });

  it('replaces a garbage lock only when it is old', () => {
    writeFileSync(lockPath(home), 'not json');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath(home), old, old);
    const lock = acquireLock(home, info());
    expect(lock.ok).toBe(true);
    if (lock.ok) lock.release();
  });

  it('treats ids that cannot be a process as not running', () => {
    expect(processIsAlive(0)).toBe(false);
    expect(processIsAlive(-5)).toBe(false);
    expect(processIsAlive(1.5)).toBe(false);
    expect(processIsAlive(process.pid)).toBe(true);
  });
});
